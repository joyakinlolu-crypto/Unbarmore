export interface CustomerIn { id: string; name: string; phone_number: string | null; total_spent_ngn: number; outstanding_debt_ngn: number; debt_since?: string | null }
/** `paid` = what they have paid: total sold less what they still owe (money received, never money promised). */
export interface CustomerRow extends CustomerIn { daysSince: number | null; owing: boolean; quiet: boolean; paid: number }
export type CustomerFilter = 'all' | 'owing' | 'quiet';

export const QUIET_DAYS = 30; // same rule as the bot's WIN BACK

export const asFilter = (v: string | undefined): CustomerFilter => (v === 'owing' || v === 'quiet' ? v : 'all');

/** `lastBought`: customer id → ISO date of their latest confirmed sale. */
export function customerRows(list: CustomerIn[], lastBought: Map<string, string>, now = Date.now()): CustomerRow[] {
  return list.map((c) => {
    const iso = lastBought.get(c.id);
    const daysSince = iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 86_400_000)) : null;
    return { ...c, paid: Math.max(0, c.total_spent_ngn - c.outstanding_debt_ngn), daysSince, owing: c.outstanding_debt_ngn > 0, quiet: daysSince !== null && daysSince >= QUIET_DAYS };
  });
}

export function countOf(rows: CustomerRow[]) {
  return { all: rows.length, owing: rows.filter((r) => r.owing).length, quiet: rows.filter((r) => r.quiet).length };
}

/** Owing: biggest debt first. Quiet: biggest past payers first (the ones most worth winning back). All: biggest payers first. */
export function pick(rows: CustomerRow[], filter: CustomerFilter, q: string): CustomerRow[] {
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, '');
  const out = rows.filter((r) =>
    (filter === 'all' || (filter === 'owing' ? r.owing : r.quiet))
    && (!needle || r.name.toLowerCase().includes(needle) || (digits.length >= 3 && (r.phone_number ?? '').replace(/\D/g, '').includes(digits))));
  return out.sort((a, b) => filter === 'owing' ? b.outstanding_debt_ngn - a.outstanding_debt_ngn : b.paid - a.paid);
}
