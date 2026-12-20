import LogoutButton from '@/components/LogoutButton';
import { requireStaffSession } from '@/lib/auth';

/** The staff member's own space: no dashboard, no money totals, no customers' balances. Only what they need to record a sale and see what they recorded. */
export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const { business } = await requireStaffSession();
  return (
    <div className="mx-auto min-h-dvh max-w-2xl pb-10">
      <header className="sticky top-0 z-10 flex items-center justify-between bg-royal px-4 py-3 pt-[max(env(safe-area-inset-top),0.75rem)] text-white">
        <span className="flex min-w-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Unbarmore" width={32} height={32} className="h-8 w-8 shrink-0 rounded-lg" />
          <span className="truncate font-semibold">{business.name}</span>
        </span>
        <span className="rounded-full bg-white/15 px-3 py-0.5 text-xs font-semibold">Staff</span>
      </header>
      {children}
      <div className="px-4"><LogoutButton /></div>
    </div>
  );
}
