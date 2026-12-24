import Link from 'next/link';
import { ngn, waLink } from '@/lib/format';
import { db } from '@/lib/supabase';
import { botNumber } from '@/lib/whatsapp';
import { marginPct, sortStock, stockState, stockSummary, type StockRow } from '@/lib/stock';

/** The shop's stock: money sitting in it, what is out, low or not moving, each product with price, cost and margin. (Moved here from the old Money tab.) */
const STATE_BADGE = {
  out: ['OUT OF STOCK', 'bg-red-100 text-red-800'],
  low: ['RUNNING LOW', 'bg-amber-100 text-amber-800'],
  slow: ['NOT MOVING', 'bg-slate-200 text-slate-700'],
} as const;

export default async function StockList({ bid }: { bid: string }) {
  const { data } = await db.from('products').select('id, name, sku_code, cost_price_ngn, selling_price_ngn, stock_qty, last_sold_at')
    .eq('business_id', bid).order('name').limit(500);
  const bot = botNumber();
  const rows: StockRow[] = (data ?? []).map((p) => ({
    id: p.id as string, name: p.name as string, sku_code: p.sku_code as string, cost_price_ngn: Number(p.cost_price_ngn),
    selling_price_ngn: Number(p.selling_price_ngn), stock_qty: Number(p.stock_qty), last_sold_at: (p.last_sold_at as string | null) ?? null,
  }));
  if (!rows.length) {
    return (
      <div className="space-y-3 py-8 text-center">
        <p className="text-slate-500">No products yet. Add them here, or upload your price list (Excel or CSV) and I’ll set up your stock in one go.</p>
        <Link href="/import?tab=products" className="inline-block rounded-xl bg-royal px-4 py-2.5 text-sm font-semibold text-white">＋ Add products</Link>
      </div>
    );
  }
  const sum = stockSummary(rows);
  const list = sortStock(rows);
  return (
    <>
      <div className="rounded-2xl bg-mist p-4">
        <p className="text-xs text-slate-500">Money sitting in your stock (at cost)</p>
        <p className="text-2xl font-bold">{ngn(sum.tied)}</p>
        <p className="mt-1 text-xs text-slate-600">
          {sum.out > 0 && <b className="text-alert">{sum.out} out of stock · </b>}
          {sum.low > 0 && <b className="text-amber-700">{sum.low} running low · </b>}
          {sum.slow > 0 ? <><b>{ngn(sum.slowValue)}</b> not moving for 3+ weeks</> : 'nothing stuck'}
        </p>
      </div>
      <Link href="/import?tab=products" className="flex items-center justify-center rounded-xl bg-royal py-2.5 text-sm font-semibold text-white">＋ Add or update products</Link>
      {sum.slow > 0 && <a href={waLink(bot, 'PROMO')} target="_blank" rel="noopener" className="flex items-center justify-center rounded-xl bg-[#25D366] py-2.5 text-sm font-semibold text-white">Turn stuck stock into cash on WhatsApp</a>}
      <ul className="space-y-2">
        {list.map((p) => {
          const st = stockState(p);
          const m = marginPct(p);
          const badge = st === 'ok' ? null : STATE_BADGE[st];
          return (
            <li key={p.id} className="flex items-center gap-3 rounded-2xl border border-slate-100 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{p.name}{badge && <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge[1]}`}>{badge[0]}</span>}</p>
                <p className="text-xs text-slate-500">
                  {p.stock_qty} left · sells {ngn(p.selling_price_ngn)} · cost {ngn(p.cost_price_ngn)}
                  {m !== null && (m < 0 ? <> · <span className="text-alert">losing {Math.abs(m)}% per item</span></> : <> · {m}% profit</>)}
                </p>
              </div>
              {(st === 'out' || st === 'low') && (
                <a href={waLink(bot, `I restocked ${p.name}: `)} target="_blank" rel="noopener" aria-label={`Record restock of ${p.name} on WhatsApp`} className="rounded-full bg-royal px-3 py-2 text-xs font-semibold text-white">Restock</a>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-center text-xs text-slate-400">To change many prices or counts at once, send your updated Excel or CSV on WhatsApp.</p>
    </>
  );
}
