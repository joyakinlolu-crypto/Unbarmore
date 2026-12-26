'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Banknote, Menu, Store, Sun } from 'lucide-react';

/** Which admin tab a page belongs to. Referrals, payouts and the activity log are reached from More. */
export function adminTab(path: string | null): 'today' | 'shops' | 'money' | 'more' | null {
  const p = path ?? '';
  const under = (x: string) => p === x || p.startsWith(`${x}/`);
  if (p === '/admin') return 'today';
  if (under('/admin/shops')) return 'shops';
  if (under('/admin/revenue') || under('/admin/payouts')) return 'money';
  if (['/admin/more', '/admin/referrals', '/admin/audit'].some(under)) return 'more';
  return null;
}

export const ADMIN_TABS = [
  { key: 'today', href: '/admin', label: 'Today', Icon: Sun },
  { key: 'shops', href: '/admin/shops', label: 'Shops', Icon: Store },
  { key: 'money', href: '/admin/revenue', label: 'Money', Icon: Banknote },
  { key: 'more', href: '/admin/more', label: 'More', Icon: Menu },
] as const;

/** Bottom bar on a phone, a row of tabs on a wide screen: the same four places as the owner app's layout. */
export default function AdminNav() {
  const on = adminTab(usePathname());
  return (
    <>
      <nav aria-label="Admin" className="hidden gap-1 md:flex">
        {ADMIN_TABS.map(({ key, href, label }) => (
          <Link key={key} href={href} aria-current={on === key ? 'page' : undefined}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${on === key ? 'bg-royal text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{label}</Link>
        ))}
      </nav>
      <nav aria-label="Admin tabs" className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid grid-cols-4">
          {ADMIN_TABS.map(({ key, href, label, Icon }) => (
            <li key={key}>
              <Link href={href} aria-current={on === key ? 'page' : undefined}
                className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${on === key ? 'text-royal' : 'text-slate-400'}`}>
                <Icon size={22} strokeWidth={on === key ? 2.5 : 2} aria-hidden />{label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
