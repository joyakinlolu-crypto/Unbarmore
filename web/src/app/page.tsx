import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { ngn, waLink } from '@/lib/format';
import { firstMessage, SITE_PRICES as P } from '@/lib/pricing';
import { botNumber } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: { absolute: 'Unbarmore: your shop’s sales, debts and sales videos on WhatsApp' },
  description: 'Send a voice note and Unbarmore records the sale, chases the people who owe you, and turns your product photos into sales videos. No app to download. Try it free on WhatsApp.',
  robots: { index: true, follow: true },
  openGraph: { title: 'Unbarmore: know if you really made money today', description: 'Sales, debts, profit and sales videos for your shop, all inside WhatsApp.', type: 'website' },
};
export const dynamic = 'force-dynamic';

const STEPS = [
  { n: '1', t: 'Tap the green button', d: 'WhatsApp opens with “Hi Unbarmore” ready. Just press send.' },
  { n: '2', t: 'Answer 3 quick questions', d: 'Your shop name, what you sell, and how you heard about us. Under a minute.' },
  { n: '3', t: 'Send your first voice note or photos', d: 'Say “sold 2 bags of rice, 30 thousand” or send 2–3 product photos. You get a record, or your first sales video, right there.' },
];
const FEATURES = [
  { e: '🎙️', t: 'Record sales by voice', d: 'Speak in English, Pidgin, Yoruba, Hausa or Igbo. Every sale, expense and part-payment is written down for you.' },
  { e: '💬', t: 'Get paid what you are owed', d: 'See who owes you, and send a polite reminder in one tap. One recovered debt often pays for the month.' },
  { e: '🎬', t: 'Sales videos from photos', d: 'Send product photos, get a short video with voiceover, your price and your number. Post it to your Status.' },
  { e: '📊', t: 'Know your real profit', d: 'A Sunday report and a 9 PM check: what came in, what went out, what you really made.' },
  { e: '🛡️', t: 'Catch fake transfer alerts', d: 'Send the bank alert screenshot before you hand over the goods.' },
  { e: '🧾', t: 'Receipts and invoices', d: 'A branded receipt or invoice for any sale, sent in the same chat.' },
];
const FAQ = [
  ['Do I need to download an app?', 'No. Unbarmore works inside the WhatsApp you already use. There is an optional dashboard on the web if you like charts.'],
  ['Is it really free to start?', `Yes. You get a ${P.trialDays}-day free trial with no card. After that you are never locked out: you keep a smaller free plan, and you can upgrade any time.`],
  ['How do I pay?', 'Inside WhatsApp, with a secure Paystack link: card, bank transfer or USSD. Your plan switches on within a minute.'],
  ['Just want to try a video first?', `You can buy a single video for ${ngn(P.tryVideo)}, with no plan.`],
  ['Who can see my sales?', 'Only you, and staff numbers you add on the Growth plan. Read our Privacy Policy for the details.'],
  ['I saw an Unbarmore video. How do I make mine?', 'Tap the green button on this page, send “Hi”, then send 2–3 photos of your product with its name and price.'],
];

export default async function Home({ searchParams }: { searchParams: Promise<{ ref?: string }> }) {
  // Someone already logged in goes straight to their dashboard; a failed lookup just shows the page.
  try { if (await getSession()) redirect('/dashboard'); } catch (e) { if ((e as { digest?: string })?.digest?.startsWith('NEXT_REDIRECT')) throw e; }
  const { ref } = await searchParams;
  const go = waLink(botNumber(), firstMessage(ref));
  const cta = 'inline-flex items-center justify-center gap-2 rounded-2xl bg-profit px-6 py-4 text-base font-bold text-white shadow-lg shadow-emerald-900/10 active:scale-[0.99]';

  return (
    <main className="mx-auto max-w-3xl px-4 pb-24 text-ink">
      <nav className="flex items-center justify-between py-4 text-sm">
        <span className="flex items-center gap-2 font-extrabold text-royal"><span className="grid h-8 w-8 place-items-center rounded-lg bg-royal text-white">U</span> Unbarmore</span>
        <Link href="/login" className="font-semibold text-accent">Log in</Link>
      </nav>

      <section className="py-8 text-center">
        <p className="mx-auto w-fit rounded-full bg-mist px-3 py-1 text-xs font-semibold text-royal">For shops and small businesses in Nigeria</p>
        <h1 className="mt-4 text-4xl font-extrabold leading-tight tracking-tight sm:text-5xl">Know if you really made money today.</h1>
        <p className="mx-auto mt-4 max-w-xl text-lg text-slate-600">Send a voice note on WhatsApp. Unbarmore records the sale, chases the people who owe you, and turns your product photos into sales videos.</p>
        <div className="mt-6 flex flex-col items-center gap-2">
          <a href={go} className={cta}>💬 Start free on WhatsApp</a>
          <p className="text-sm text-slate-500">{P.trialDays} days free · no card · no app to download</p>
        </div>
      </section>

      <section className="rounded-3xl bg-gradient-to-br from-royal to-accent p-6 text-white">
        <h2 className="text-xl font-extrabold">Saw an Unbarmore video and want to make yours?</h2>
        <p className="mt-1 text-blue-100">You are in the right place. It takes about two minutes:</p>
        <a href={go} className="mt-4 inline-flex rounded-xl bg-white px-5 py-3 font-bold text-royal">Make my first video →</a>
      </section>

      <section id="how" className="py-10">
        <h2 className="text-2xl font-extrabold">How to start (3 steps)</h2>
        <ol className="mt-4 grid gap-3">
          {STEPS.map((s) => (
            <li key={s.n} className="flex gap-4 rounded-2xl border border-slate-100 p-4 shadow-sm">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-royal font-bold text-white">{s.n}</span>
              <span><b className="block">{s.t}</b><span className="text-slate-600">{s.d}</span></span>
            </li>
          ))}
        </ol>
        <div className="mt-5 text-center"><a href={go} className={cta}>💬 Start free on WhatsApp</a></div>
      </section>

      <section className="py-6">
        <h2 className="text-2xl font-extrabold">What you get</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <div key={f.t} className="rounded-2xl border border-slate-100 p-4 shadow-sm">
              <p className="text-2xl">{f.e}</p><b className="mt-1 block">{f.t}</b><p className="mt-1 text-sm text-slate-600">{f.d}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="pricing" className="py-10">
        <h2 className="text-2xl font-extrabold">Simple prices</h2>
        <p className="mt-1 text-slate-600">Start free. Pay only when it is making you money.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-3xl border-2 border-accent p-5">
            <b className="text-lg">⭐ Starter</b>
            <p className="mt-1 text-3xl font-extrabold">{ngn(P.starter.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
            <p className="text-sm text-slate-500">or {ngn(P.starter.annual)}/year (2 months free)</p>
            <ul className="mt-3 space-y-1 text-sm"><li>✅ Unlimited sales and expense logging</li><li>✅ Voice notes in your language</li><li>✅ {P.starter.videos} sales videos a month, no watermark</li><li>✅ Debt reminders, receipts, flyers, Sunday report</li></ul>
          </div>
          <div className="rounded-3xl border border-slate-200 p-5">
            <b className="text-lg">🚀 Growth</b>
            <p className="mt-1 text-3xl font-extrabold">{ngn(P.growth.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
            <p className="text-sm text-slate-500">or {ngn(P.growth.annual)}/year (2 months free)</p>
            <ul className="mt-3 space-y-1 text-sm"><li>✅ Everything in Starter</li><li>✅ {P.growth.videos} videos a month</li><li>✅ Up to 10 staff numbers, with sale alerts to you</li><li>✅ Live Google Sheets and priority help</li></ul>
          </div>
        </div>
        <p className="mt-3 text-center text-sm text-slate-500">Just want to test it? Buy a single video for {ngn(P.tryVideo)}, no plan needed.</p>
      </section>

      <section className="py-6">
        <h2 className="text-2xl font-extrabold">Questions</h2>
        <div className="mt-3 divide-y divide-slate-100 rounded-2xl border border-slate-100">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group p-4"><summary className="cursor-pointer list-none font-semibold">{q}</summary><p className="mt-2 text-sm text-slate-600">{a}</p></details>
          ))}
        </div>
      </section>

      <section className="my-10 rounded-3xl bg-mist p-6 text-center">
        <h2 className="text-2xl font-extrabold">Ready to see your real numbers?</h2>
        <p className="mt-1 text-slate-600">Two minutes on WhatsApp. No card.</p>
        <div className="mt-4"><a href={go} className={cta}>💬 Start free on WhatsApp</a></div>
      </section>

      <footer className="flex flex-wrap items-center justify-center gap-4 border-t border-slate-100 pt-4 text-xs text-slate-500">
        <Link href="/privacy" className="underline">Privacy</Link><Link href="/terms" className="underline">Terms</Link><Link href="/login" className="underline">Log in</Link><span>© Unbarmore</span>
      </footer>

      <a href={go} className="fixed inset-x-4 bottom-4 z-10 mx-auto flex max-w-md items-center justify-center gap-2 rounded-2xl bg-profit py-3.5 font-bold text-white shadow-xl sm:hidden">💬 Start free on WhatsApp</a>
    </main>
  );
}
