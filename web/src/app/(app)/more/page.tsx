import Link from 'next/link';
import { BarChart3, CalendarDays, ChevronRight, CircleHelp, Crown, FileText, Gift, HandCoins, MessageCircle, Settings, Users } from 'lucide-react';
import { requireSession } from '@/lib/auth';
import { waLink } from '@/lib/format';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'More' };
export const dynamic = 'force-dynamic';

/** Everything that is not an everyday tab, in one plain list. */
export default async function More() {
  await requireSession();
  const rows: { href: string; label: string; sub: string; Icon: typeof Users; tone: string; external?: boolean }[] = [
    { href: '/ledger?tab=debtors', label: 'Who owes me', sub: 'Everyone who owes you, with a reminder for each', Icon: HandCoins, tone: 'bg-amber-50 text-amber-600' },
    { href: '/ledger?tab=customers', label: 'Customers', sub: 'Who buys, who has gone quiet', Icon: Users, tone: 'bg-purple-50 text-purple-600' },
    { href: '/invoices', label: 'Invoices', sub: 'What a customer will pay, with your logo', Icon: FileText, tone: 'bg-indigo-50 text-indigo-600' },
    { href: '/month', label: 'This month', sub: 'Sales, profit, costs and where the money goes', Icon: CalendarDays, tone: 'bg-blue-50 text-blue-600' },
    { href: '/charts', label: 'Charts and reports', sub: 'Your best days, best sellers, this period vs before', Icon: BarChart3, tone: 'bg-sky-50 text-sky-600' },
    { href: '/advisor', label: 'Ask your advisor', sub: 'Questions about your money, customers and prices', Icon: MessageCircle, tone: 'bg-teal-50 text-teal-600' },
    { href: '/referrals', label: 'Refer and earn', sub: 'Cash for every shop you bring that subscribes', Icon: Gift, tone: 'bg-amber-50 text-amber-600' },
    { href: '/plans', label: 'Plans', sub: 'Your plan, and paying for it', Icon: Crown, tone: 'bg-blue-50 text-royal' },
    { href: '/settings', label: 'Settings', sub: 'Business profile, logo, devices, alerts', Icon: Settings, tone: 'bg-slate-100 text-slate-600' },
    { href: waLink(botNumber(), 'HELP'), label: 'Help', sub: 'Ask us on WhatsApp', Icon: CircleHelp, tone: 'bg-emerald-50 text-emerald-600', external: true },
  ];
  return (
    <main className="space-y-3 p-3">
      <h1 className="px-1 text-xl font-extrabold">More</h1>
      <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm">
        {rows.map(({ href, label, sub, Icon, tone, external }) => {
          const inner = (
            <>
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${tone}`}><Icon size={20} aria-hidden /></span>
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{label}</span><span className="block truncate text-xs text-slate-500">{sub}</span></span>
              <ChevronRight size={16} className="shrink-0 text-slate-300" aria-hidden />
            </>
          );
          return <li key={label}>{external ? <a href={href} target="_blank" rel="noopener" className="flex items-center gap-3 p-3.5">{inner}</a> : <Link href={href} className="flex items-center gap-3 p-3.5">{inner}</Link>}</li>;
        })}
      </ul>
    </main>
  );
}
