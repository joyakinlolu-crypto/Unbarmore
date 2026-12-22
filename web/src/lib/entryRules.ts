/** The rules of the New entry form, apart from the screen, so they can be tested. The WhatsApp side checks everything again: this only saves a round trip. */
export type Kind = 'sale' | 'expense' | 'customer_paid';
export type Method = 'cash' | 'transfer' | 'pos';
export type Paid = 'full' | 'part' | 'none';
export const CATEGORIES = ['Fuel/Diesel', 'Logistics/Dispatch', 'Rent/Utilities', 'Salaries', 'Data/Airtime', 'Packaging', 'Marketing', 'Food', 'Bank/POS charges', 'Repairs', 'Taxes/Levies', 'Other'] as const;
export const naira = (n: number) => '₦' + n.toLocaleString('en-NG');

/** "50,000" or "50000" → 50000. Anything else (letters, decimals, nothing) → 0, which the form refuses. */
export const whole = (v: string): number => { const d = String(v).replace(/[,\s]/g, ''); return /^\d{1,9}$/.test(d) ? Number(d) : 0; };

export interface FormState {
  kind: Kind; item: string; qty: string; amount: string; paid: Paid; paidAmt: string; method: Method; customer: string;
  category: (typeof CATEGORIES)[number]; note: string; debtor: string; date: string; today: string;
}
export interface Owing { name: string; owes: number }

export const paidNow = (f: FormState): number => { const t = whole(f.amount); return f.paid === 'full' ? t : f.paid === 'none' ? 0 : whole(f.paidAmt); };

/** What is wrong with the form, in the owner's words, or null when it can be sent. */
export function entryProblem(f: FormState, owing: Owing[]): string | null {
  const total = whole(f.amount);
  if (!total) return 'Enter the amount.';
  if (f.kind === 'sale') {
    if (!f.item.trim()) return 'What did you sell?';
    if (!(Number(f.qty) > 0)) return 'How many?';
    const p = paidNow(f);
    if (f.paid === 'part' && (p <= 0 || p >= total)) return 'Enter what the customer paid now. It must be less than the price.';
    if (f.paid !== 'full' && f.customer.trim().length < 2) return `Who owes the balance of ${naira(total - p)}? Add the customer's name.`;
  }
  if (f.kind === 'customer_paid') {
    if (!f.debtor) return 'Pick who paid.';
    const o = owing.find((x) => x.name === f.debtor);
    if (o && total > o.owes) return `${f.debtor} owes ${naira(o.owes)}.`;
  }
  return null;
}

/** The entry as it is sent. Only what applies to this kind: nothing else leaves the form. */
export function buildEntry(f: FormState): Record<string, unknown> {
  const total = whole(f.amount), day = f.date && f.date !== f.today ? { date: f.date } : {};
  if (f.kind === 'sale') {
    const p = paidNow(f);
    return { kind: 'sale', item: f.item.trim(), quantity: Number(f.qty), amount_ngn: total, ...(f.paid !== 'full' ? { paid_ngn: p } : {}), ...(p > 0 ? { method: f.method } : {}), ...(f.customer.trim() ? { customer_name: f.customer.trim() } : {}), ...day };
  }
  if (f.kind === 'expense') return { kind: 'expense', category: f.category, ...(f.note.trim() ? { note: f.note.trim() } : {}), amount_ngn: total, method: f.method, ...day };
  return { kind: 'customer_paid', customer_name: f.debtor, amount_ngn: total, method: f.method, ...day };
}

/** What the form starts with when an owner corrects a saved entry. */
export interface EditStart { /** how many other entries were saved in the same message (they stay as they are) */ together?: number; id: string; kind: 'sale' | 'expense'; item: string; qty: string; amount: string; paid: Paid; paidAmt: string; method: Method; customer: string; category: (typeof CATEGORIES)[number]; note: string; date: string }

export interface SavedRow { id: string; tx_type: string; description: string; category: string | null; quantity: number | string; total_amount_ngn: number | string; amount_paid_ngn: number | string; payment_method: string | null; transaction_date: string; customers: { name: string } | null }

/** A saved sale or expense, as the form's starting values. Anything else can not be corrected here (null). */
export function editStart(r: SavedRow): EditStart | null {
  if (r.tx_type !== 'sale' && r.tx_type !== 'expense') return null;
  const total = Math.round(Number(r.total_amount_ngn)), paid = Math.round(Number(r.amount_paid_ngn));
  const method: Method = r.payment_method === 'transfer' || r.payment_method === 'pos' ? r.payment_method : 'cash';
  const date = new Date(new Date(r.transaction_date).getTime() + 3_600_000).toISOString().slice(0, 10);
  const base = { id: r.id, qty: String(Number(r.quantity) || 1), amount: String(total), method, date };
  if (r.tx_type === 'expense') {
    const category = (CATEGORIES as readonly string[]).includes(r.category ?? '') ? (r.category as (typeof CATEGORIES)[number]) : 'Other';
    return { ...base, kind: 'expense', item: '', paid: 'full', paidAmt: '', customer: '', category, note: r.description === category ? '' : r.description.slice(0, 80) };
  }
  const item = /^\s*[\d.,]+\s*[×x]\s*(.+)$/i.exec(r.description)?.[1]?.trim() ?? r.description.trim();
  return { ...base, kind: 'sale', item: item.slice(0, 80), paid: paid >= total ? 'full' : paid <= 0 ? 'none' : 'part', paidAmt: paid > 0 && paid < total ? String(paid) : '', customer: r.customers?.name ?? '', category: 'Other', note: '' };
}
