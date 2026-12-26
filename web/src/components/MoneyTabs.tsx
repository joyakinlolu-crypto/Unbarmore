import Link from 'next/link';

/** Money has two parts: what shops pay us (Revenue) and what we owe shops from referrals (Payouts). */
export default function MoneyTabs({ on, waiting }: { on: 'revenue' | 'payouts'; waiting: number }) {
  const tab = (href: string, key: 'revenue' | 'payouts', label: string) => (
    <Link href={href} aria-current={on === key ? 'page' : undefined} className={`rounded-full px-3 py-1.5 text-sm font-semibold ${on === key ? 'bg-royal text-white' : 'bg-white text-slate-600 shadow-sm'}`}>{label}</Link>
  );
  return (
    <nav aria-label="Money" className="flex gap-2">
      {tab('/admin/revenue', 'revenue', 'Revenue')}
      {tab('/admin/payouts', 'payouts', waiting ? `Payouts · ${waiting} waiting` : 'Payouts')}
    </nav>
  );
}
