'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { BookOpen, Boxes, House, Menu, MessageCircle, Minus, Plus, X } from 'lucide-react';

/** Which bottom tab a page belongs to. Everything reached from "More" lights up More. */
export function activeTab(path: string | null): 'home' | 'ledger' | 'stock' | 'more' | null {
  const p = path ?? '';
  const under = (x: string) => p === x || p.startsWith(`${x}/`);
  if (under('/dashboard')) return 'home';
  if (under('/ledger')) return 'ledger';
  if (under('/stock')) return 'stock';
  if (['/more', '/month', '/charts', '/advisor', '/invoices', '/referrals', '/settings', '/plans', '/import', '/rooms'].some(under)) return 'more';
  return null;
}

const SIDE = [
  [{ key: 'home', href: '/dashboard', label: 'Home', Icon: House }, { key: 'ledger', href: '/ledger', label: 'Ledger', Icon: BookOpen }],
  [{ key: 'stock', href: '/stock', label: 'Stock', Icon: Boxes }, { key: 'more', href: '/more', label: 'More', Icon: Menu }],
] as const;

/**
 * The bottom bar: Home, Ledger, a raised + in the middle, Stock, More. The + opens a sheet with the three ways to record something, so nothing floats over the page.
 * In the admin's read-only view of a shop there is nothing to record, so the + is not shown.
 */
export default function Nav({ waLink, readOnly = false }: { waLink: string; readOnly?: boolean }) {
  const on = activeTab(usePathname());
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [open]);
  const tab = ({ key, href, label, Icon }: (typeof SIDE)[number][number]) => (
    <li key={key}>
      <Link href={href} prefetch aria-current={on === key ? 'page' : undefined}
        className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${on === key ? 'text-royal' : 'text-slate-400'}`}>
        <Icon size={22} strokeWidth={on === key ? 2.5 : 2} aria-hidden />{label}
      </Link>
    </li>
  );
  return (
    <>
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur" aria-label="Main">
        <ul className="mx-auto grid max-w-2xl grid-cols-5 items-end">
          {SIDE[0].map(tab)}
          <li className="flex justify-center">
            {readOnly ? <span aria-hidden className="h-14 w-14" /> : (
              <button type="button" onClick={() => setOpen(true)} aria-label="Record something" aria-haspopup="dialog" aria-expanded={open}
                className="-translate-y-4 grid h-14 w-14 place-items-center rounded-full border-4 border-white bg-royal text-white shadow-lg shadow-blue-900/30 active:scale-95">
                <Plus size={26} strokeWidth={2.75} aria-hidden />
              </button>
            )}
          </li>
          {SIDE[1].map(tab)}
        </ul>
      </nav>
      {open && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Record something" onClick={(e) => e.stopPropagation()}
            className="pb-safe mx-auto w-full max-w-2xl space-y-2.5 rounded-t-3xl bg-white p-5">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-base font-bold">What do you want to record?</h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-slate-400"><X size={20} /></button>
            </div>
            <Link href="/entry?type=sale" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-3.5 text-sm font-bold text-emerald-800">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-600 text-white"><Plus size={18} aria-hidden /></span>Record a sale
            </Link>
            <Link href="/entry?type=expense" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-2xl bg-rose-50 p-3.5 text-sm font-bold text-rose-800">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-rose-600 text-white"><Minus size={18} aria-hidden /></span>Record an expense
            </Link>
            <a href={waLink} target="_blank" rel="noopener" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-2xl bg-slate-100 p-3.5 text-sm font-bold text-slate-800">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#25D366] text-white"><MessageCircle size={18} aria-hidden /></span>Send a voice note on WhatsApp
            </a>
          </div>
        </div>
      )}
    </>
  );
}
