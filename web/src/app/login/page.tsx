import { redirect } from 'next/navigation';
import LoginForm from '@/components/LoginForm';
import PasteLinkForm from '@/components/PasteLinkForm';
import { getAnySession } from '@/lib/auth';
import { botNumber } from '@/lib/whatsapp';

export const metadata = { title: 'Log in' };

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const who = await getAnySession(); if (who) redirect(who.role === 'staff' ? '/staff' : '/dashboard'); // truly logged in (DB-verified), not just a well-formed cookie
  const { error } = await searchParams;
  return (
    <main className="grid min-h-dvh place-items-center bg-royal p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl">
        <div className="mb-5 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="Unbarmore" width={64} height={64} className="mx-auto mb-3 h-16 w-16 rounded-2xl" />
          <h1 className="text-xl font-bold">Unbarmore</h1>
          <p className="text-sm text-slate-500">Your business co-pilot — no password needed</p>
        </div>
        <LoginForm bot={botNumber()} expired={error === 'expired'} />
        <PasteLinkForm />
        <p className="mt-5 text-center text-xs text-slate-400">
          By continuing you agree to our <a href="/terms" className="underline">Terms</a> and <a href="/privacy" className="underline">Privacy Policy</a>.
        </p>
      </div>
    </main>
  );
}
