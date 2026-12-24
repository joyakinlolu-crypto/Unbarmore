import StockList from '@/components/StockList';
import { requireSession } from '@/lib/auth';

export const metadata = { title: 'Stock' };
export const dynamic = 'force-dynamic';

export default async function Stock() {
  const { business: b } = await requireSession();
  return (
    <main className="space-y-3 p-3">
      <h1 className="px-1 text-xl font-extrabold">Stock</h1>
      <StockList bid={b.id} />
    </main>
  );
}
