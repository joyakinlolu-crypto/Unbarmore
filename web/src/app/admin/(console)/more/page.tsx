import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

export const metadata = { title: 'More' };

const ROWS = [
  ['/admin/payouts', '💸', 'Payouts', 'Referral cash waiting to be paid'],
  ['/admin/referrals', '🤝', 'Referrals', 'Who brought who, and what they earned'],
  ['/admin/audit', '📜', 'Activity log', 'Everything done in this admin console'],
] as const;

export default function AdminMore() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-extrabold">More</h1>
      <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl bg-white shadow-sm">
        {ROWS.map(([href, icon, title, sub]) => (
          <li key={href}><Link href={href} className="flex items-center gap-3 p-4 hover:bg-slate-50">
            <span className="text-xl" aria-hidden>{icon}</span>
            <span className="flex-1"><span className="block font-semibold">{title}</span><span className="block text-xs text-slate-500">{sub}</span></span>
            <ChevronRight size={18} className="text-slate-400" aria-hidden />
          </Link></li>
        ))}
      </ul>
    </div>
  );
}
