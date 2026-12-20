import RoomsBoard from '@/components/RoomsBoard';
import { requireSession } from '@/lib/auth';
import { botConfigured } from '@/lib/botApi';

export const metadata = { title: 'Room bills' };
export const dynamic = 'force-dynamic';

export default async function Rooms() {
  const { readOnly, business } = await requireSession();
  return (
    <main className="space-y-4 p-4">
      <header><h1 className="text-2xl font-extrabold">Room bills</h1><p className="text-sm text-slate-500">Each guest has a running bill. Add food, drinks and deposits as they happen. At checkout it becomes your sales, by section.</p></header>
      {readOnly ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Read-only admin view: nothing can be changed here.</p>
        : !botConfigured() ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Room bills in the app are not switched on yet. Please use WhatsApp for now.</p>
        : business.tabs_enabled !== true ? <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Room bills are not switched on for your account yet.</p>
        : <RoomsBoard />}
    </main>
  );
}
