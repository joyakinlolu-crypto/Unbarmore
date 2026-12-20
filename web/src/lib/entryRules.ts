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
