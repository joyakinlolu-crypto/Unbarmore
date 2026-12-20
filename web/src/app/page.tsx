import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getAnySession } from '@/lib/auth';
import { ngn, waLink } from '@/lib/format';
import { firstMessage, LITE_FEATURES, LITE_NOT_INCLUDED, liteOnSale, SITE_PRICES as P } from '@/lib/pricing';
import { botNumber } from '@/lib/whatsapp';

export const metadata: Metadata = {
  title: { absolute: 'Unbarmore: keep more of the money your business makes' },
  description: 'Send a voice note on WhatsApp. Unbarmore records the sale, writes reminders for the people who owe you (you review and send), remembers every customer who asked, and turns your photos into sales videos. 14 days free, no card, no app.',
  robots: { index: true, follow: true },
  openGraph: { title: 'Unbarmore: keep more of the money your business makes', description: 'Know what you received, who owes you and who to follow up. Sales videos and flyers too, all inside WhatsApp.', type: 'website' },
};
export const dynamic = 'force-dynamic';

const STEPS = [
  { n: '1', t: 'Tap the green button', d: 'WhatsApp opens with “Hi Unbarmore” ready. Just press send.' },
  { n: '2', t: 'Answer a few quick questions', d: 'Your shop name, what you sell, and how you heard about us. You can answer by voice. About a minute.' },
  { n: '3', t: 'Send your first voice note or photos', d: 'Say “sold 2 bags of rice, 30 thousand” or send 2–3 product photos. You get a record, or your first sales video, right there.' },
];
const FEATURES = [
  { e: '🎙️', t: 'Record sales by voice', d: 'Speak in English, Pidgin, Yoruba, Hausa or Igbo. Every sale, expense and part-payment is written down for you.' },
  { e: '💬', t: 'Get paid what you are owed', d: 'See who owes you. Unbarmore writes a polite reminder for each person. You review it and press send. One debt paid can cover the month.' },
  { e: '🎬', t: 'Sales videos from photos', d: 'Send product photos, get a short video with voiceover, your price and your number. Post it to your Status.' },
  { e: '📊', t: 'Know what you really made', d: 'A Sunday report and a 9 PM check: what came in, what went out. Tell it what your goods cost and it shows your profit.' },
  { e: '🛡️', t: 'Spot suspicious transfer screenshots', d: 'Send the bank alert screenshot before you hand over the goods. Unbarmore flags what looks suspicious or was already used. It cannot confirm the money arrived, so always check your bank app.' },
  { e: '🎯', t: 'No customer slips away', d: 'Someone says “let me think” or “how much?” Forward their message to Unbarmore. It remembers, reminds you to follow up, and tells you when they buy.' },
  { e: '🧾', t: 'Professional invoices in seconds', d: 'Say it, get a branded PDF with your logo, payment plan and due dates. Forward it to your customer. Receipts too.' },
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
    <main className="mx-auto max-w-3xl px-4 pb-24 text-ink">
      <nav className="flex items-center justify-between py-4 text-sm">
        <span className="flex items-center gap-2 font-extrabold text-royal"><span className="grid h-8 w-8 place-items-center rounded-lg bg-royal text-white">U</span> Unbarmore</span>
        <Link href="/login" className="font-semibold text-accent">Log in</Link>
      </nav>

      <section className="py-8 text-center">
        <p className="mx-auto w-fit rounded-full bg-mist px-3 py-1 text-xs font-semibold text-royal">For shops, services and small businesses in Nigeria</p>
        <h1 className="mt-4 text-4xl font-extrabold leading-tight tracking-tight sm:text-5xl">Keep more of the money your business makes.</h1>
        <p className="mx-auto mt-4 max-w-xl text-lg text-slate-600">Know what you really made. Keep track of who owes you. Follow up with customers before opportunities disappear. Just send a voice note on WhatsApp. <b className="text-ink">First record in about a minute. No app to download.</b></p>
        <div className="mt-6 flex flex-col items-center gap-2">
          <a href={go} className={cta}>💬 Start free on WhatsApp</a>
          <p className="text-sm text-slate-500">{P.trialDays} days free · no card · nothing to cancel</p>
        </div>
      </section>

      <section className="rounded-3xl bg-gradient-to-br from-royal to-accent p-6 text-white">
        <h2 className="text-xl font-extrabold">Saw an Unbarmore video and want to make yours?</h2>
        <p className="mt-1 text-blue-100">You are in the right place. Tap, say hi, send 2–3 photos with the name and price.</p>
        <a href={go} className="mt-4 inline-flex rounded-xl bg-white px-5 py-3 font-bold text-royal">Make my first video →</a>
      </section>

      <section className="py-10">
        <p className="text-sm font-semibold uppercase tracking-wide text-accent">Picture this</p>
        <h2 className="mt-1 text-2xl font-extrabold">It is 9 PM. Did you make money today?</h2>
        <div className="mt-4 space-y-4 text-[17px] leading-relaxed text-slate-700">
          <p>You sold all day. Customers came. Some paid. Some said <i>“I will send it tomorrow.”</i> Now the shop is quiet, and you open WhatsApp to count up.</p>
          <p>Who owes you? How much did you really sell? Did you spend more than you made? You scroll through a hundred chats and… you guess.</p>
          <p>Somewhere in those chats is <b className="text-ink">money you already earned</b> that nobody is following up, because asking feels awkward and you are tired. And the product you meant to advertise? Another week without a post.</p>
          <p>That is not a customer problem. Your customers are fine. It is that your sales, your debts and your follow-ups live <b className="text-ink">in your head and in your chats</b>.</p>
          <p className="rounded-2xl bg-mist p-4 font-semibold text-ink">Unbarmore is for that exact night. You say it. We write it down, prepare reminders for the people who owe you, and help you make adverts. You get your evening back.</p>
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

      <section className="pb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-accent">Look professional. Get paid on time.</p>
        <h2 className="mt-1 text-2xl font-extrabold">A proper invoice in one voice note</h2>
        <p className="mt-2 text-slate-600">Customers take you more seriously, and pay faster, when you send a real invoice. No Word, no Excel, no retyping.</p>
        <div className="mt-4 space-y-2">
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-tr-sm bg-emerald-100 p-3 text-sm">🎙️ “Invoice for Mama Tunde, 2 lace 50 thousand each, half now, half in 2 weeks.”</div>
          <div className="w-fit max-w-[90%] rounded-2xl rounded-tl-sm border border-slate-200 bg-white p-3 text-sm shadow-sm">
            <b>🧾 INVOICE INV-014</b> · Mama Tunde<br />2 × Lace — ₦100,000<br /><b>Payment plan:</b> ₦50,000 now · ₦50,000 in 2 weeks<br />⏳ Valid until Friday<br /><span className="text-slate-500">📎 PDF with your logo and bank details, ready to forward.</span>
          </div>
        </div>
        <ul className="mt-4 space-y-2 text-slate-700">
          <li>🎨 <b>Your brand on it:</b> your logo, business name and contact.</li>
          <li>📅 <b>Payment plans and due dates:</b> “half now, half in 2 weeks” is understood.</li>
          <li>💰 <b>Part-payments tracked:</b> say “INV-014 paid 20k” and it keeps what they still owe.</li>
          <li>⏰ <b>Reminded when a payment is due:</b> your morning note asks “did Mama Tunde pay the deposit?” so nothing slips.</li>
          <li>✅ <b>Paid? It lands in your books</b> as a sale, so your profit stays true.</li>
          <li>⏳ <b>Starter adds a validity period and expiry reminders</b> in your morning note, so an old offer does not stay open forever.</li>
        </ul>
        <div className="mt-4 text-center"><a href={go} className={cta}>💬 Send my first invoice</a></div>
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

      <section className="my-10 rounded-3xl bg-mist p-6 text-center">
        <h2 className="text-2xl font-extrabold">Tonight, know what came in.</h2>
        <p className="mt-1 text-slate-600">Tap, say hi, send one voice note. That is the whole setup.</p>
        <div className="mt-4"><a href={go} className={cta}>💬 Start free on WhatsApp</a></div>
      </section>

      <footer className="flex flex-wrap items-center justify-center gap-4 border-t border-slate-100 pt-4 text-xs text-slate-500">
        <Link href="/privacy" className="underline">Privacy</Link><Link href="/terms" className="underline">Terms</Link><Link href="/login" className="underline">Log in</Link><span>© Unbarmore</span>
      </footer>

      <a href={go} className="fixed inset-x-4 bottom-4 z-10 mx-auto flex max-w-md items-center justify-center gap-2 rounded-2xl bg-profit py-3.5 font-bold text-white shadow-xl sm:hidden">💬 Start free on WhatsApp</a>
    </main>
  );
}
