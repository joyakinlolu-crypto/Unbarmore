'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Entries made on WhatsApp appear on screen by themselves: the page asks for fresh figures every little while, and only while someone is looking at it. */
export default function AutoRefresh({ everyMs = 25_000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') router.refresh(); };
    const id = setInterval(tick, everyMs);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, [router, everyMs]);
  return null;
}
