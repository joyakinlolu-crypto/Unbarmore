/** Reading what the owner typed or pasted into the Add customers / Add products box. Pure, so it can be tested. The WhatsApp side reads and cleans everything again before saving. */
export interface CustomerLine { name: string; phone?: string }
export interface ProductLine { name: string; price?: number; cost?: number; quantity?: number }
export const MAX_LINES = 500;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** "₦15,000" · "15000" · "15k" · "1.5m" → 15000 …; anything else → undefined. */
export function money(raw: string): number | undefined {
  const t = raw.replace(/[₦,\s]|ngn|naira/gi, '').toLowerCase();
  const m = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]) * (m[2] === 'k' ? 1_000 : m[2] === 'm' ? 1_000_000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

const PHONE = /(?:\+?234|0)[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{4}|\+?\d{10,13}/;
const PHONE_WHOLE = new RegExp(`^(?:${PHONE.source})$`);
const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** One customer per line: "Femi Ade 08031234567", "Kalu, 0805 123 4567" or just "Mama Tunde". */
export function parseCustomerLines(text: string): { rows: CustomerLine[]; unread: string[]; tooMany: boolean } {
  const rows: CustomerLine[] = [], unread: string[] = [];
  for (const line of lines(text)) {
    const phone = PHONE.exec(line)?.[0];
    const name = (phone ? line.replace(phone, ' ') : line).replace(/[,;:\t|–-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/\p{L}{2}/u.test(name)) { unread.push(line); continue; }
    rows.push(phone ? { name, phone: phone.replace(/[\s-]/g, '') } : { name });
  }
  return { rows: rows.slice(0, MAX_LINES), unread, tooMany: rows.length > MAX_LINES };
}

/** One product per line: "Honey, 5000, 3000, 12" = name, selling price, cost price, number in stock. Prices may be written 5k or ₦5,000. A line with only "Lace 15000" is a price. */
export function parseProductLines(text: string): { rows: ProductLine[]; unread: string[]; tooMany: boolean } {
  const rows: ProductLine[] = [], unread: string[] = [];
  for (const line of lines(text)) {
    // a comma between digits and exactly three digits (5,000) is a thousands comma, not a separator
    let parts = line.split(/[;\t|]+|(?<!\d),|,(?!\d{3}(?!\d))/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 1) {
      // No commas: "Lace 15000", "Honey 250ml 7000 3500" or "1 Acre of land 5,000,000 3,000,000". The numbers at the END of the line are the price, the cost and the stock, in that order;
      // a number inside the name ("250ml", a leading "1") stays in the name.
      const tokens = line.split(/\s+/), nums: string[] = [];
      while (tokens.length > 1 && nums.length < 3 && /^₦?\d[\d,]*(?:\.\d+)?[km]?$/i.test(tokens[tokens.length - 1]!)) nums.unshift(tokens.pop()!);
      if (nums.length) parts = [tokens.join(' '), ...nums];
    }
    const name = (parts[0] ?? '').replace(/[:=-]+$/, '').trim();
    const price = parts[1] ? money(parts[1]) : undefined, cost = parts[2] ? money(parts[2]) : undefined;
    const q = parts[3] ? Number(parts[3].replace(/[,\s]/g, '')) : undefined;
    const quantity = q !== undefined && Number.isFinite(q) && q >= 0 ? q : undefined;
    const bad = (parts[1] && price === undefined) || (parts[2] && cost === undefined) || (parts[3] && quantity === undefined);
    if (!/\p{L}{2}/u.test(name) || bad || (price === undefined && cost === undefined && quantity === undefined)) { unread.push(line); continue; }
    rows.push({ name, ...(price !== undefined ? { price } : {}), ...(cost !== undefined ? { cost } : {}), ...(quantity !== undefined ? { quantity } : {}) });
  }
  return { rows: rows.slice(0, MAX_LINES), unread, tooMany: rows.length > MAX_LINES };
}

/** The rows of the typing table: a row is used when anything is typed in it; a row with numbers but no name is reported (by its position) instead of being guessed at. */
export interface TableProduct { name: string; price: string; cost: string; qty: string }
export interface TableCustomer { name: string; phone: string }
export function productsFromTable(rows: TableProduct[]): { rows: ProductLine[]; problems: string[] } {
  const out: ProductLine[] = [], problems: string[] = [];
  rows.forEach((r, i) => {
    const name = r.name.replace(/\s+/g, ' ').trim(), any = [r.price, r.cost, r.qty].some((v) => v.trim()) || name;
    if (!any) return;
    const price = r.price.trim() ? money(r.price) : undefined, cost = r.cost.trim() ? money(r.cost) : undefined;
    const q = r.qty.trim() ? Number(r.qty.replace(/[,\s]/g, '')) : undefined, qty = q !== undefined && Number.isFinite(q) && q >= 0 ? q : undefined;
    if (!/\p{L}{2}/u.test(name)) { problems.push(`Row ${i + 1}: write the product name.`); return; }
    if ((r.price.trim() && price === undefined) || (r.cost.trim() && cost === undefined) || (r.qty.trim() && qty === undefined)) { problems.push(`Row ${i + 1} (${name}): a price, cost or stock number could not be read. Use numbers like 5000 or 5k.`); return; }
    if (price === undefined && cost === undefined && qty === undefined) { problems.push(`Row ${i + 1} (${name}): add at least a selling price, a cost price or how many you have.`); return; }
    out.push({ name, ...(price !== undefined ? { price } : {}), ...(cost !== undefined ? { cost } : {}), ...(qty !== undefined ? { quantity: qty } : {}) });
  });
  return { rows: out.slice(0, MAX_LINES), problems };
}
export function customersFromTable(rows: TableCustomer[]): { rows: CustomerLine[]; problems: string[] } {
  const out: CustomerLine[] = [], problems: string[] = [];
  rows.forEach((r, i) => {
    const name = r.name.replace(/\s+/g, ' ').trim(), phone = r.phone.replace(/[\s-]/g, '');
    if (!name && !phone) return;
    if (!/\p{L}{2}/u.test(name)) { problems.push(`Row ${i + 1}: write the customer's name.`); return; }
    if (phone && !PHONE_WHOLE.test(phone)) { problems.push(`Row ${i + 1} (${name}): that phone number does not look right. Leave it empty if you do not have it.`); return; }
    out.push(phone ? { name, phone } : { name });
  });
  return { rows: out.slice(0, MAX_LINES), problems };
}

export const FILE_OK = /\.(csv|xlsx|txt)$/i;

const hits = new Map<string, number[]>();
/** A small brake on repeat taps per shop (the WhatsApp side limits it too): more than 30 tries in a minute is refused. */
export function tooManyImportTries(id: string, now = Date.now()): boolean { const r = (hits.get(id) ?? []).filter((t) => now - t < 60_000); r.push(now); hits.set(id, r); return r.length > 30; }
export const resetImportBrake = (): void => hits.clear();
