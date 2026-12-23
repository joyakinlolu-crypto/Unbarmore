'use client';
import { MessageCircle } from 'lucide-react';
import { usePathname } from 'next/navigation';

/** Pages where the page itself is a typing box: the floating buttons would sit on top of it, so they are not shown there. */
export const NO_FLOATING_ON: readonly string[] = ['/advisor'];
export const floatingHidden = (pathname: string | null): boolean => !!pathname && NO_FLOATING_ON.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** The "+ Entry" and "Log" buttons that float above the bottom menu. */
export default function FloatingActions({ showEntry, waLink }: { showEntry: boolean; waLink: string }) {
  if (floatingHidden(usePathname())) return null;
  return (
    <>
      {showEntry && <a href="/entry" aria-label="Record a new entry in the app" className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-[7.5rem] z-20 flex h-14 items-center gap-1.5 rounded-full bg-accent px-5 text-sm font-bold text-white shadow-lg shadow-blue-900/20">＋ Entry</a>}
      <a href={waLink} target="_blank" rel="noopener" aria-label="Log a sale or expense on WhatsApp"
        className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-20 flex h-14 items-center gap-2 rounded-full bg-[#25D366] px-5 text-sm font-bold text-white shadow-lg shadow-emerald-900/25 active:scale-95">
        <MessageCircle size={20} aria-hidden /> Log
      </a>
    </>
  );
}
