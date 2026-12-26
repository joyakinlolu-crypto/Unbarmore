import { loadPayouts } from '@/lib/adminData';
import { ngn, waLink, watDate } from '@/lib/format';
import { botNumber } from '@/lib/whatsapp';
import MoneyTabs from '@/components/MoneyTabs';

export const metadata = { title: 'Payouts' };
const STATUS: Record<string, { label: string; cls: string }> = {
  requested: { label: 'Waiting', cls: 'bg-amber-100 text-amber-800' },
  paid: { label: 'Paid', cls: 'bg-emerald-100 text-emerald-800' },
  rejected: { label: 'Rejected', cls: 'bg-slate-200 text-slate-600' },
};

/**
 * Referral cash shops asked us to pay out. Paying or rejecting is still done by sending PAID / REJECT to the bot from the admin phone (that also tells the shop),
 * so this page only makes it one tap: the button opens WhatsApp to the bot with the command typed. Waiting ones come first.
 */
export default async function Payouts() {
  const rows = await loadPayouts();
  const waiting = rows.filter((r) => r.status === 'requested');
  const done = rows.filter((r) => r.status !== 'requested');
  const owed = waiting.reduce((a, r) => a + Number(r.amount_ngn), 0);
  const bot = botNumber();
  const card = (r: (typeof rows)[number]) => {
    const st = STATUS[r.status] ?? { label: r.status, cls: 'bg-slate-100 text-slate-600' };
    return (
      <li key={r.ref} className="rounded-2xl bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div><p className="font-semibold">{r.businesses?.name ?? 'Unknown shop'}</p><p className="font-mono text-xs text-slate-400">{r.ref} · {watDate(r.created_at)}</p></div>
          <div className="text-right"><p className="text-lg font-extrabold">{ngn(Number(r.amount_ngn))}</p><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${st.cls}`}>{st.label}</span></div>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm">
          <dt className="text-slate-500">Bank</dt><dd className="font-medium">{r.bank_name ?? '—'}</dd>
          <dt className="text-slate-500">Account</dt><dd className="select-all font-mono font-medium">{r.account_number ?? '—'}</dd>
        </dl>
        {r.status === 'requested' && bot && (
          <div className="mt-3 flex flex-wrap gap-2">
            <a href={waLink(bot, `PAID ${r.ref}`)} target="_blank" rel="noopener" className="rounded-xl bg-[#25D366] px-4 py-2 text-sm font-bold text-white">✅ I paid it: tell the bot</a>
            <a href={waLink(bot, `REJECT ${r.ref}`)} target="_blank" rel="noopener" className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Reject</a>
          </div>
        )}
      </li>
    );
  };
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-extrabold">Money</h1>
      <MoneyTabs on="payouts" waiting={waiting.length} />
      <section className="rounded-2xl bg-white p-4 shadow-sm">
        <p className="text-xs uppercase tracking-wide text-slate-400">Waiting to be paid</p>
        <p className="mt-1 text-2xl font-bold">{ngn(owed)}</p>
        <p className="text-sm text-slate-500">{waiting.length ? `${waiting.length} request${waiting.length === 1 ? '' : 's'}` : 'Nothing waiting.'}</p>
      </section>
      <p className="rounded-xl bg-slate-100 p-3 text-sm text-slate-600"><b>How to pay one:</b> send the money from your bank app to the account below, then tap <b>I paid it: tell the bot</b>. WhatsApp opens with <b>PAID WD-…</b> typed: send it from the admin phone and the shop is told. Rejecting works the same way.</p>
      {waiting.length > 0 && <ul className="space-y-3">{waiting.map(card)}</ul>}
      {done.length > 0 && (
        <details className="rounded-2xl bg-white p-4 shadow-sm">
          <summary className="cursor-pointer font-semibold text-slate-600">Done ({done.length})</summary>
          <ul className="mt-3 space-y-3">{done.map(card)}</ul>
        </details>
      )}
      {!rows.length && <p className="rounded-2xl bg-white p-6 text-center text-sm text-slate-400 shadow-sm">No payout requests yet.</p>}
    </div>
  );
}
