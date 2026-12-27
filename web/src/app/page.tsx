import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getAnySession } from '@/lib/auth';
import { ngn, waLink } from '@/lib/format';
import { firstMessage, LITE_FEATURES, LITE_NOT_INCLUDED, liteOnSale, SITE_PRICES as P } from '@/lib/pricing';
import { botNumber } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: { absolute: 'Unbarmore: stop losing sales, debts and repeat customers' },
  description: 'Send a voice note on WhatsApp. Unbarmore records the sale, writes reminders for the people who owe you (you review and send), remembers every customer who asked, and turns your photos into sales videos. 14 days free, no card, no app.',
  robots: { index: true, follow: true },
  openGraph: { title: 'Unbarmore: keep more of the money your business makes', description: 'Know what you received, who owes you and who to follow up. Sales videos and flyers too, all inside WhatsApp.', type: 'website' },
};
export const dynamic = 'force-dynamic';

const STEPS = [
  { n: '1', t: 'Tap the green button', d: 'WhatsApp opens with “Hi Unbarmore” ready. Just press send.' },
  { n: '2', t: 'Tap one button', d: 'Products, services or both. That is all we ask before your first record.' },
  { n: '3', t: 'Send your first voice note or photos', d: 'Say “sold 2 bags of rice, 30 thousand” or send 2–3 product photos. You get a record, or your first sales video, right there.' },
];
const FEATURES = [
  { e: '🎙️', t: 'Record sales by voice', d: 'Speak in English, Pidgin or Yoruba. Every sale, expense and part-payment is written down for you.' },
  { e: '💬', t: 'Know who owes you, and ask politely', d: 'See who owes you. Unbarmore writes a polite reminder for each person. You review it and press send. One debt paid can cover the month.' },
  { e: '🎬', t: 'Sales videos from photos', d: 'Send product photos, get a short video with voiceover, your price and your number. Post it to your Status.' },
  { e: '📊', t: 'Know what you really made', d: 'A Sunday report and a 9 PM check: what came in, what went out. Tell it what your goods cost and it shows your profit.' },
  { e: '🧮', t: 'Find missing money in one message', d: 'Send CLOSE at the end of the day and see the cash you should have in hand. Count it, send COUNT and the amount, and Unbarmore tells you exactly how much is missing.' },
  { e: '🛡️', t: 'Spot suspicious transfer screenshots', d: 'Send the bank alert screenshot before you hand over the goods. Unbarmore flags what looks suspicious or was already used. It cannot confirm the money arrived, so always check your bank app.' },
  { e: '🎯', t: 'No customer slips away', d: 'Someone says “let me think” or “how much?” Forward their message to Unbarmore. It remembers, reminds you to follow up, and tells you when they buy.' },
  { e: '👥', t: 'Your best customers, and who went quiet', d: 'See who pays you the most, and get told when a regular customer has not bought in 30 days or more. Unbarmore writes the message to bring them back. You send it.' },
  { e: '🧾', t: 'Professional invoices in seconds', d: 'Say it, get a branded PDF with your logo, payment plan, due dates and your bank details, so customers know where to pay. Forward it to your customer. Receipts too.' },
];
const FAQ = [
  ['Does it count money I have not received?', 'No. Unbarmore counts the money in your hand. If you sell for ₦6,000,000 and only ₦500,000 has been paid, your note says “Received ₦500,000, ₦5,500,000 still owed”, and your profit counts only what has been paid.'],
  ['A customer asked the price and went quiet. Can it help?', 'Yes. Forward their message (or a screenshot of the chat) to Unbarmore. It keeps a list of who asked, reminds you when to follow up, and marks it as won when they buy.'],
  ['I am not good with phones or apps.', 'If you can send a voice note on WhatsApp, you can use Unbarmore. There is nothing to install and nothing to learn: you talk, it writes.'],
  ['Do I need to download an app?', 'No. Unbarmore works inside the WhatsApp you already use. There is an optional dashboard on the web if you like charts.'],
  ['Is it really free to start?', `Yes. You get a ${P.trialDays}-day free trial with no card. After that you are never locked out: you keep a smaller free plan, and you can upgrade any time.`],
  ['How do I pay?', 'Inside WhatsApp, with a secure Paystack link: card, bank transfer or USSD. Your plan switches on within a minute.'],
  ['Just want to test the videos first?', `Make 3 videos with no watermark for ${ngn(P.tryVideo3)}. Pay once, no plan, no subscription.`],
  ['Who can see my sales?', 'Only you, and staff numbers you add on the Growth plan. Read our Privacy Policy for the details.'],
  ['I saw an Unbarmore video. How do I make mine?', 'Tap the green button on this page, send “Hi”, then send 2–3 photos of your product with its name and price.'],
];

export default async function Home({ searchParams }: { searchParams: Promise<{ ref?: string; src?: string }> }) {
  // Someone already logged in goes straight to their dashboard; a failed lookup just shows the page.
  try { const who = await getAnySession(); if (who) redirect(who.role === 'staff' ? '/staff' : '/dashboard'); } catch (e) { if ((e as { digest?: string })?.digest?.startsWith('NEXT_REDIRECT')) throw e; }
  const { ref, src } = await searchParams;
  // ?src=flyer (or video, radio...) tags the visitor's first message so the WEEKLY report shows which channel brought them.
  const go = waLink(botNumber(), firstMessage(ref, src ?? 'web'));
  const goPlan = (plan: 'lite' | 'starter' | 'growth') => waLink(botNumber(), firstMessage(ref, `${src ?? 'web'}-${plan}`));
  const myPlans = waLink(botNumber(), 'PLANS');
  const buyVideos = waLink(botNumber(), 'BUY VIDEOS');
  const goTest = waLink(botNumber(), firstMessage(ref, `${src ?? 'web'}-test`));
  const cta = 'inline-flex items-center justify-center gap-2 rounded-2xl bg-profit px-6 py-4 text-base font-bold text-white shadow-lg shadow-emerald-900/10 active:scale-[0.99]';

  return (
    <div className="pb-24 text-ink">
      <header className="sticky top-0 z-30 border-b border-slate-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <span className="flex items-center gap-2 text-lg font-extrabold text-royal"><span className="grid h-8 w-8 place-items-center rounded-lg bg-royal text-white">U</span> Unbarmore</span>
          <span className="flex items-center gap-3">
            <Link href="/login" className="text-sm font-semibold text-accent">Log in</Link>
            <a href={go} className="hidden items-center gap-2 rounded-full bg-profit px-4 py-2 text-sm font-bold text-white sm:inline-flex">💬 Start free trial</a>
          </span>
        </div>
      </header>

      <section className="bg-gradient-to-b from-slate-50 to-white pb-14 pt-10 lg:pb-20 lg:pt-16">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 lg:grid-cols-12">
          <div className="space-y-5 text-center lg:col-span-7 lg:text-left">
            <p className="inline-block rounded-full bg-blue-50 px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-royal">For Nigerian business owners tired of being busy with nothing to show</p>
            <h1 className="text-3xl font-extrabold leading-tight sm:text-4xl lg:text-5xl">Stop guessing where your money went.</h1>
            <p className="text-lg font-bold text-ink sm:text-xl">Stop losing sales, uncollected debts and repeat customers.</p>
            <p className="mx-auto max-w-2xl text-base leading-relaxed text-slate-600 sm:text-lg lg:mx-0">Send a quick voice note in <b className="text-ink">English, Pidgin or Yoruba</b>. Unbarmore records every sale and counts the money in your hand, checks transfer screenshots for warning signs, writes a polite reminder for everyone who owes you (you review it and press send), shows who pays you most, and tells you when a regular customer stops buying.</p>
            <div className="flex flex-col items-center gap-2.5 pt-1 lg:items-start">
              <a href={go} className={cta}>💬 Start my {P.trialDays}-day free trial on WhatsApp →</a>
              <p className="text-xs font-medium text-slate-500">No card. Nothing to download. Your first record takes about a minute.</p>
            </div>
          </div>
          <div className="flex flex-col items-center gap-2 lg:col-span-5">
            <div className="w-[270px] overflow-hidden rounded-[38px] border-[10px] border-slate-900 bg-slate-900 shadow-2xl sm:w-[300px]">
              <video src="/assets/unbarmore-demo.mp4" poster="/assets/unbarmore-poster.jpg" autoPlay loop muted playsInline preload="metadata" width={540} height={1080}
                aria-label="A voice note on WhatsApp, Unbarmore's real reply with Confirm, then who owes me and a ready reminder" className="block h-auto w-full" />
            </div>
            <p className="text-xs text-slate-500">Real Unbarmore replies, with a sample shop.</p>
          </div>
        </div>
      </section>

      <section className="bg-slate-900 py-14 text-white">
        <div className="mx-auto max-w-4xl space-y-4 px-5 text-center">
          <h2 className="text-2xl font-extrabold sm:text-3xl">Every day you guess, money quietly leaks out.</h2>
          <p className="text-base leading-relaxed text-slate-300 sm:text-lg">Customers forget balances because asking feels awkward. A regular buyer stops coming back and you do not notice for three months. A fake or reused alert slips past a busy moment. By 9 PM you are tired, and still guessing whether you actually made a profit.</p>
        </div>
      </section>

      <main className="mx-auto max-w-3xl px-4 pt-8">
      <section className="rounded-3xl bg-gradient-to-br from-royal to-accent p-6 text-white">
        <h2 className="text-xl font-extrabold">Saw an Unbarmore video and want to make yours?</h2>
        <p className="mt-1 text-blue-100">You are in the right place. Tap, say hi, send 2–3 photos with the name and price.</p>
        <a href={go} className="mt-4 inline-flex rounded-xl bg-white px-5 py-3 font-bold text-royal">Make my first video →</a>
      </section>

      <section className="py-12">
        <div className="mx-auto mb-8 max-w-2xl text-center">
          <h2 className="text-2xl font-extrabold sm:text-3xl">Everything you get free for the next {P.trialDays} days</h2>
          <p className="mt-2 text-slate-600">Built for how real businesses run in Nigeria. (Some features have a monthly limit on the trial. See the prices below.)</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {FEATURES.map((f) => (
            <div key={f.t} className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50/50 p-5">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-100 text-xl" aria-hidden>{f.e}</span>
              <h3 className="font-bold">{f.t}</h3>
              <p className="text-sm text-slate-600">{f.d}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="pb-6">
        <h2 className="text-2xl font-extrabold">Before and after</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 p-5">
            <b className="text-alert">Today</b>
            <ul className="mt-2 space-y-2 text-sm text-slate-700">
              <li>❌ “I think we made something.” You guess your profit.</li>
              <li>❌ Debts remembered only when you feel bold enough to ask.</li>
              <li>❌ No time for adverts, so nothing gets posted.</li>
              <li>❌ Old customers go quiet and you never notice.</li>
              <li>❌ Someone asked the price, you were busy, and they bought somewhere else.</li>
              <li>❌ “Please send me an invoice” means retyping it in Word.</li>
            </ul>
          </div>
          <div className="rounded-2xl border-2 border-profit p-5">
            <b className="text-profit">With Unbarmore</b>
            <ul className="mt-2 space-y-2 text-sm text-slate-700">
              <li>✅ Say the sale, it is recorded. Add what it cost you and you see your profit.</li>
              <li>✅ A polite reminder is written for you, ready to send.</li>
              <li>✅ Send photos, get a sales video with voice and price.</li>
              <li>✅ Customers who stopped buying are listed so you can bring them back.</li>
              <li>✅ Every “how much?” is remembered and followed up.</li>
              <li>✅ A branded invoice with a payment plan, in one voice note.</li>
            </ul>
          </div>
        </div>
        <p className="mt-4 rounded-2xl bg-mist p-4 text-center text-sm text-slate-700">A part-time assistant to write down sales, collect what people owe you and make adverts can cost <b>₦100,000 a month or more</b>. Unbarmore Starter is <b>{ngn(P.starter.monthly)}</b>, and the first {P.trialDays} days are free.</p>
      </section>

      <section className="pb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-accent">Never lose a customer again</p>
        <h2 className="mt-1 text-2xl font-extrabold">“Let me think about it” should not mean “goodbye”</h2>
        <p className="mt-2 text-slate-600">Every day someone asks your price, hears it, and goes quiet. You are busy, you forget, and they buy from the next person. Unbarmore keeps a notebook so that does not happen.</p>
        <div className="mt-4 space-y-2">
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-sm bg-emerald-100 p-3 text-sm">↪️ <i>Forwarded:</i> “Good evening, how much is the 3-bedroom flat? I will get back to you.”</div>
          <div className="w-fit max-w-[90%] rounded-2xl rounded-tl-sm border border-slate-200 bg-white p-3 text-sm shadow-sm">🎯 Saved. I will remind you in 2 days to follow up.<br /><span className="text-slate-500">When they buy, I will tell you it is now a sale.</span></div>
        </div>
        <ul className="mt-4 space-y-2 text-slate-700">
          <li>📲 <b>Forward the message</b> or send a screenshot of the chat. No typing.</li>
          <li>⏰ <b>A reminder at the right time</b>, with a ready message you can send.</li>
          <li>🏆 <b>Marked as won</b> when they become a sale.</li>
        </ul>
      </section>

      <section className="pb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-accent">Honest numbers</p>
        <h2 className="mt-1 text-2xl font-extrabold">We count the money in your hand</h2>
        <p className="mt-2 text-slate-600">Sold ₦6,000,000 of land but only ₦500,000 has come in? Most apps still say you made ₦6 million. Unbarmore will not.</p>
        <div className="mt-4 w-fit max-w-full rounded-2xl rounded-tl-sm border border-slate-200 bg-white p-3 text-sm shadow-sm">
          <b>☀️ Yesterday</b><br />Received ₦500,000 · ₦5,500,000 still owed (sold ₦6,000,000)<br />Profit so far ₦166,667
        </div>
        <p className="mt-3 text-slate-600">What is owed is shown as owed, with a reminder ready for you to send. It becomes profit only when it is paid.</p>
      </section>

      <section className="pb-6">
        <h2 className="text-xl font-extrabold">Made for how you sell</h2>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          {['👗 Fashion and fabric', '🛒 Provisions and shops', '🍲 Food and catering', '🏠 Land and property', '💇 Beauty and services', '🔧 Technicians and trades', '📦 Online sellers'].map((x) => (
            <span key={x} className="rounded-full bg-mist px-3 py-1 font-semibold text-royal">{x}</span>
          ))}
        </div>
        <p className="mt-3 text-sm text-slate-600">Part-payments, instalments and “I will pay on Friday” are understood, and you are reminded when each one is due.</p>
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


      {/* Disclosed on purpose: these are the founder's own family businesses, in their own approved words. Never presented as independent customers. */}
      <section className="py-8" aria-label="Our own family businesses">
        <h2 className="text-2xl font-extrabold sm:text-3xl">We use it in our own family businesses</h2>
        <p className="mt-1 text-slate-600">Unbarmore started at home. These are our own shops, so we tell you that up front.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <figure className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">Family</span>
          <blockquote className="text-base leading-relaxed text-slate-700">“Before, I could not tell where my money was going. Now I send a voice note after each sale and I can see what came in, what went out and who owes me. Being organised helped me pay back a ₦400,000 loan I used to run the business.”</blockquote>
          <figcaption className="text-sm"><b className="text-ink">Olayemi, AsoEwa Fabrics</b> · Gbagi Market · <span className="text-slate-500">the founder’s wife</span></figcaption>
        </figure>
        <figure className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">Family</span>
          <blockquote className="text-base leading-relaxed text-slate-700">“We sell palm oil and honey, mostly in small amounts. Small money is the easiest to lose track of. Now every sale gets recorded, even late at night when the evening reminder says we haven’t entered anything yet. Seeing our real profit made it easier to set money aside instead of spending it anyhow. And our customers love getting a receipt the same day they buy.”</blockquote>
          <figcaption className="text-sm"><b className="text-ink">Acenook</b> · palm oil and honey · <span className="text-slate-500">the founder’s own business</span></figcaption>
        </figure>
        </div>
        <p className="mt-3 text-xs text-slate-500">Their experience, in their own words. Your results depend on your business.</p>
      </section>

      <section id="pricing" className="py-10">
        <h2 className="text-2xl font-extrabold sm:text-3xl">Simple, transparent prices</h2>
        <p className="mt-1 text-slate-600">Start free for {P.trialDays} days. Pay only when it is making you money.</p>
        <div className={`mt-4 grid gap-3 ${liteOnSale() ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          {liteOnSale() && (
            <div className="rounded-3xl border border-slate-200 p-5">
              <b className="text-lg">🌱 Lite</b>
              <p className="mt-1 text-3xl font-extrabold">{ngn(P.lite.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
              <p className="text-sm text-slate-500">or {ngn(P.lite.annual)}/year (2 months free)</p>
              <ul className="mt-3 space-y-1 text-sm">{LITE_FEATURES.map((f) => <li key={f.title}>✅ {f.title}</li>)}<li>✅ Voice notes in your language</li></ul>
              <p className="mt-2 text-xs text-slate-500">{LITE_NOT_INCLUDED}</p>
              <a href={goPlan('lite')} className="mt-4 block rounded-xl border border-accent py-3 text-center font-bold text-accent">Start free, then choose Lite</a>
            </div>
          )}
          <div className="rounded-3xl border-2 border-accent p-5">
            <b className="text-lg">⭐ Starter</b>{liteOnSale() && <span className="ml-2 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white">Recommended</span>}
            <p className="mt-1 text-3xl font-extrabold">{ngn(P.starter.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
            <p className="text-sm text-slate-500">or {ngn(P.starter.annual)}/year (2 months free)</p>
            <ul className="mt-3 space-y-1 text-sm"><li>✅ Unlimited sales and expense logging</li><li>✅ Voice notes in your language</li><li>✅ {P.starter.videos} sales videos a month, no watermark</li><li>✅ Debt reminders, receipts, flyers, Sunday report</li><li>✅ Your own brand colour on receipts, invoices and flyers</li></ul>
            <a href={goPlan('starter')} className="mt-4 block rounded-xl bg-accent py-3 text-center font-bold text-white">Start free, then choose Starter</a>
          </div>
          <div className="rounded-3xl border border-slate-200 p-5">
            <b className="text-lg">🚀 Growth</b>
            <p className="mt-1 text-3xl font-extrabold">{ngn(P.growth.monthly)}<span className="text-base font-medium text-slate-500">/month</span></p>
            <p className="text-sm text-slate-500">or {ngn(P.growth.annual)}/year (2 months free)</p>
            <ul className="mt-3 space-y-1 text-sm"><li>✅ Everything in Starter</li><li>✅ {P.growth.videos} videos a month</li><li>✅ Up to 10 staff numbers, with sale alerts to you</li><li>✅ Live Google Sheets sync</li></ul>
            <a href={goPlan('growth')} className="mt-4 block rounded-xl border border-accent py-3 text-center font-bold text-accent">Start free, then choose Growth</a>
          </div>
        </div>
        <div className="mt-4 rounded-3xl bg-mist p-5 text-center">
          <b className="text-lg">🎟️ Want to test it first?</b>
          <p className="mt-1 text-slate-700">Your free trial already includes sales videos. Want more before you decide? <b>Make 3 videos, with no watermark, for {ngn(P.tryVideo3)}.</b> Pay once. No plan.</p>
          <a href={goTest} className="mt-3 inline-flex rounded-xl bg-accent px-5 py-3 font-bold text-white">Start free, then test 3 videos</a>
        </div>
        <p className="mt-2 text-center text-sm">Already using Unbarmore? <a href={myPlans} className="font-semibold text-accent underline">Open my plans and pay on WhatsApp</a> · <a href={buyVideos} className="font-semibold text-accent underline">Buy 3 videos ({ngn(P.tryVideo3)})</a></p>
      </section>

      <section className="py-6">
        <h2 className="text-2xl font-extrabold">Questions</h2>
        <div className="mt-3 divide-y divide-slate-100 rounded-2xl border border-slate-100">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group p-4"><summary className="cursor-pointer list-none font-semibold">{q}</summary><p className="mt-2 text-sm text-slate-600">{a}</p></details>
          ))}
        </div>
      </section>

      <section className="py-6">
        <div className="rounded-3xl border-2 border-profit p-6">
          <h2 className="text-xl font-extrabold">Nothing to lose</h2>
          <ul className="mt-3 space-y-2 text-slate-700">
            <li>🆓 {P.trialDays} days free. We do not ask for a card.</li>
            <li>🔓 When it ends, you are never locked out. You keep a smaller free plan and your records stay yours.</li>
            <li>🧾 Pay only if it is helping: one debt paid can cover a month.</li>
            <li>💬 Stuck? Send HELP in the same chat and pick your problem.</li>
          </ul>
        </div>
      </section>


      </main>

      <section className="mt-6 bg-royal py-14 text-center text-white">
        <div className="mx-auto max-w-3xl space-y-5 px-5">
          <h2 className="text-2xl font-extrabold sm:text-3xl">Stop guessing where your money went.</h2>
          <p className="text-base text-blue-100 sm:text-lg">Tap, say hi, send one voice note. That is the whole setup. Tonight, know what came in.</p>
          <a href={go} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-profit px-7 py-4 text-base font-extrabold text-white shadow-xl">💬 Start my {P.trialDays}-day free trial on WhatsApp →</a>
        </div>
      </section>

      <footer className="flex flex-wrap items-center justify-center gap-4 py-6 text-xs text-slate-500">
        <Link href="/privacy" className="underline">Privacy</Link><Link href="/terms" className="underline">Terms</Link><Link href="/login" className="underline">Log in</Link><span>© Unbarmore</span>
      </footer>

      <a href={go} className="fixed inset-x-4 bottom-4 z-10 mx-auto flex max-w-md items-center justify-center gap-2 rounded-2xl bg-profit py-3.5 font-bold text-white shadow-xl sm:hidden">💬 Start free on WhatsApp</a>
    </div>
  );
}
