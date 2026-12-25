import { requireAdmin } from '@/lib/admin';
import AdminNav from '@/components/AdminNav';
import { endSessionAction } from './actions';

export const metadata = { title: { default: 'Admin', template: '%s · Admin' }, robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  return (
    <div className="min-h-dvh bg-slate-50 pb-20 md:pb-0">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
          <span className="flex items-center gap-2 font-extrabold text-ink"><span className="grid h-8 w-8 place-items-center rounded-lg bg-royal text-sm text-white">U</span>Admin</span>
          <div className="flex-1"><AdminNav /></div>
          <form action={endSessionAction}><button className="text-sm font-semibold text-slate-500 hover:text-ink">Log out</button></form>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4">{children}</main>
    </div>
  );
}
