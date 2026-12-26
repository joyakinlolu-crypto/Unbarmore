import Link from 'next/link';
import { loadShops } from '@/lib/adminData';
import { daysAgo, STATUS_ICON, STATUS_LABEL, STATUS_MEANS, type ShopStatus } from '@/lib/adminMetrics';
import { ngn } from '@/lib/format';

export const metadata = { title: 'Shops' };
const TIER: Record<string, string> = { trial: 'Trial', free_limited: 'Free', lite: 'Lite', starter_5k: 'Starter', growth_15k: 'Growth' };
const ago = (iso: string | null) => { if (!iso) return 'never'; const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000); return h < 1 ? 'just now' : h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`; };
const ORDER: ShopStatus[] = ['habit', 'trying', 'stalled', 'never_started', 'new'];

export default async function Shops({ searchParams }: { searchParams: Promise<{ q?: string; status?: string }> }) {
  const sp = await searchParams;
  const q = (sp.q ?? '').toLowerCase().replace(/[^\p{L}\p{N} .'@+-]/gu, '').trim().slice(0, 40);
  const status = ORDER.find((s) => s === sp.status) ?? null;
  const all = await loadShops();
  const counts = Object.fromEntries(ORDER.map((s) => [s, all.filter((x) => x.status === s).length])) as Record<ShopStatus, number>;
  const shops = all.filter((s) => (!status || s.status === status) && (!q || s.name.toLowerCase().includes(q) || s.phone.includes(q.replace(/\D/g, '') || '\u0000')));
  const chip = (href: string, on: boolean, text: string) => (
    <Link href={href} aria-current={on ? 'page' : undefined} className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold ${on ? 'bg-royal text-white' : 'bg-white text-slate-600 shadow-sm'}`}>{text}</Link>
  );
  const messaged = (iso: string | null, n: number) => (iso ? `${daysAgo(iso)}${n > 1 ? ` (${n}×)` : ''}` : '—');
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold">Shops</h1>
      <nav aria-label="Filter by status" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {chip(q ? `/admin/shops?q=${encodeURIComponent(q)}` : '/admin/shops', !status, `All ${all.length}`)}
        {ORDER.map((s) => chip(`/admin/shops?status=${s}${q ? `&q=${encodeURIComponent(q)}` : ''}`, status === s, `${STATUS_ICON[s]} ${STATUS_LABEL[s]} ${counts[s]}`))}
      </nav>
      {status && <p className="rounded-xl bg-blue-50 px-3 py-2 text-sm text-royal"><b>{STATUS_LABEL[status]}:</b> {STATUS_MEANS[status]}.</p>}
      <form className="flex gap-2">
        {status && <input type="hidden" name="status" value={status} />}
        <input name="q" defaultValue={q} placeholder="Search by shop name or phone" className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" />
        <button className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Search</button>
      </form>
      <p className="text-sm text-slate-500">{shops.length} of {all.length} shops</p>

      <ul className="space-y-2 md:hidden">
        {shops.map((s) => (
          <li key={s.id}><Link href={`/admin/shops/${s.id}`} className="block rounded-2xl bg-white p-4 shadow-sm">
            <div className="flex items-start justify-between gap-3"><span className="font-semibold text-royal">{s.name}</span><span className="whitespace-nowrap text-xs">{STATUS_ICON[s.status]} {STATUS_LABEL[s.status]}</span></div>
            <div className="mt-1 text-xs text-slate-500">{TIER[s.tier] ?? s.tier} · {s.activeDays7}/7 active days · last seen {ago(s.lastSeen)}</div>
            <div className="mt-1 text-xs text-slate-500">Sales 30d {ngn(s.revenue30)}{s.owed ? ` · owed ${ngn(s.owed)}` : ''}</div>
            <div className={`mt-1 text-xs ${s.lastMessagedAt ? 'text-emerald-700' : 'text-slate-400'}`}>{s.lastMessagedAt ? `💬 Messaged ${messaged(s.lastMessagedAt, s.timesMessaged)}${s.repliedAt ? ' · replied' : ''}` : 'Not messaged yet'}</div>
          </Link></li>
        ))}
        {!shops.length && <li className="rounded-2xl bg-white p-6 text-center text-sm text-slate-400">No shops match.</li>}
      </ul>

      <div className="hidden overflow-x-auto rounded-2xl bg-white shadow-sm md:block">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-400"><tr><th className="p-3">Shop</th><th className="p-3">Status</th><th className="p-3">Plan</th><th className="p-3 text-right">Active days</th><th className="p-3 text-right">Sales 30d</th><th className="p-3 text-right">Owed</th><th className="p-3">Last seen</th><th className="p-3">Messaged</th></tr></thead>
          <tbody>
            {shops.map((s) => (
              <tr key={s.id} className="border-t border-slate-100 hover:bg-slate-50">
                <td className="p-3"><Link href={`/admin/shops/${s.id}`} className="font-semibold text-royal hover:underline">{s.name}</Link><div className="text-xs text-slate-400">{s.phone}</div></td>
                <td className="p-3 whitespace-nowrap">{STATUS_ICON[s.status]} {STATUS_LABEL[s.status]}</td>
                <td className="p-3">{TIER[s.tier] ?? s.tier}</td>
                <td className="p-3 text-right">{s.activeDays7}/7</td>
                <td className="p-3 text-right">{ngn(s.revenue30)}</td>
                <td className="p-3 text-right">{s.owed ? ngn(s.owed) : '—'}</td>
                <td className="p-3 whitespace-nowrap text-slate-500">{ago(s.lastSeen)}</td>
                <td className="p-3 whitespace-nowrap text-slate-500">{messaged(s.lastMessagedAt, s.timesMessaged)}{s.repliedAt ? ' · replied' : ''}</td>
              </tr>
            ))}
            {!shops.length && <tr><td colSpan={8} className="p-6 text-center text-slate-400">No shops match.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
