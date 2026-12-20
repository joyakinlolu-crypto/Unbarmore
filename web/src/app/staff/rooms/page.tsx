import Link from 'next/link';
import RoomsBoard from '@/components/RoomsBoard';
import { requireStaffSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';

export const metadata = { title: 'Room bills' };
export const dynamic = 'force-dynamic';

export default async function StaffRooms() {
  const { business } = await requireStaffSession();
  return (
    <main className="space-y-4 p-4">
      <Link href="/staff" className="text-sm font-semibold text-royal">← My page</Link>
      <header><h1 className="text-2xl font-extrabold">Room bills</h1><p className="text-sm text-slate-500">Open a room, add what the guest orders, take a deposit, and check them out. The owner is told about each one.</p></header>
      {!botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Room bills in the app are not switched on yet. Please use WhatsApp for now.</p>
        : business.tabs_enabled !== true ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Room bills are not switched on for this account.</p>
        : <RoomsBoard />}
    </main>
  );
}
