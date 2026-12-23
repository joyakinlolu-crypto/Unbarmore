'use client';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Send } from 'lucide-react';
import { Md } from './Md';

export interface Msg { id: string; role: 'user' | 'assistant'; content: string }
const CHIPS = [
  'Where is my money leaking this month?',
  'Which customers should I call back this week, and what do I say?',
  'Write me a WhatsApp post to sell my best product this weekend',
  'Which of my products should I put the price up on?',
];

/** "Good morning" / "Good afternoon" / "Good evening" by the time in Lagos. */
export function greetingFor(now: Date): string {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Lagos' }).format(now));
  return h >= 17 || h < 4 ? 'Good evening' : h < 12 ? 'Good morning' : 'Good afternoon';
}

export default function Chat({ initial, tier, bot, freeLeft, freeLimit, prefill = '', name = '' }: { initial: Msg[]; tier: string; bot: string; freeLeft: number | null; freeLimit: number; prefill?: string; name?: string }) {
  // Every visit opens with a welcome and a fresh page. The earlier conversation is kept (the advisor still remembers it) and is one tap away.
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [showEarlier, setShowEarlier] = useState(false);
  const [hello, setHello] = useState('Hello');
  useEffect(() => setHello(greetingFor(new Date())), []);
  const [input, setInput] = useState(prefill); // a chart's "ask your advisor" link pre-fills the question; the owner presses send
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'slow' | 'fail' | null>(null);
  const [left, setLeft] = useState(freeLeft);
  const [copied, setCopied] = useState<string | null>(null);
  const exhausted = left !== null && left <= 0;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msgs.length) end.current?.scrollIntoView({ block: 'end' }); }, [msgs, left]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setNotice(null); setBusy(true); setInput('');
    const uid = crypto.randomUUID(), aid = crypto.randomUUID();
    setMsgs((m) => [...m, { id: uid, role: 'user', content: message }, { id: aid, role: 'assistant', content: '' }]);
    const rollback = () => setMsgs((m) => m.filter((x) => x.id !== uid && x.id !== aid));
    // The server stops at 25s; this is the browser's own safety net so the screen can never sit on "Checking your numbers…".
    const ctl = new AbortController(); const hardStop = setTimeout(() => ctl.abort(), 32_000);
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }), signal: ctl.signal });
      if (res.status === 402) { rollback(); setLeft(0); return; }
      if (res.status === 429) { rollback(); setInput(message); setNotice('slow'); return; }
      if (res.status === 401) { window.location.href = '/login'; return; }
      if (!res.ok || !res.body) { rollback(); setInput(message); setNotice('fail'); return; }

      const reader = res.body.getReader(); const dec = new TextDecoder(); let acc = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        const bad = acc.indexOf('\u0000ERR:');
        const shown = bad >= 0 ? acc.slice(0, bad) : acc;
        setMsgs((m) => m.map((x) => (x.id === aid ? { ...x, content: shown } : x)));
        if (bad >= 0) { rollback(); setInput(message); setNotice('fail'); return; }
      }
      if (left !== null) setLeft(Math.max(0, left - 1));
    } catch { rollback(); setInput(message); setNotice('fail'); }
    finally { clearTimeout(hardStop); setBusy(false); }
  }

  const copy = async (id: string, t: string) => {
    try { await navigator.clipboard.writeText(t); setCopied(id); setTimeout(() => setCopied(null), 1500); } catch { /* blocked */ }
  };

  const bubble = (m: Msg) => (
    <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
      <div className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed ${m.role === 'user' ? 'bg-royal text-white' : 'bg-mist text-ink'}`}>
        {m.role === 'user' ? m.content : m.content ? <Md text={m.content} /> : <span className="animate-pulse text-slate-400">Checking your numbers…</span>}
        {m.role === 'assistant' && m.content && !busy && (
          <div className="mt-2 flex gap-3 border-t border-slate-200 pt-2 text-xs text-slate-500">
            <button onClick={() => copy(m.id, m.content)} className="flex items-center gap-1">{copied === m.id ? <Check size={14} /> : <Copy size={14} />}{copied === m.id ? 'Copied' : 'Copy'}</button>
            <a href={`https://wa.me/?text=${encodeURIComponent(m.content.replace(/\*\*/g, '*'))}`} className="flex items-center gap-1" target="_blank" rel="noopener">Send on WhatsApp</a>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-7.5rem)] flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {msgs.length === 0 && (
          <div className="space-y-3 pt-2">
            <div className="rounded-2xl bg-mist p-4">
              <p className="text-lg font-extrabold">{hello}{name ? `, ${name}` : ''} 👋</p>
              <p className="mt-0.5 text-[15px] text-slate-600">What is on your mind today? Ask me about your money, your customers, your marketing, your stock or your prices. I can see your last 30 days.</p>
            </div>
            <div className="flex flex-col gap-2">
              {CHIPS.map((c) => (
                <button key={c} onClick={() => send(c)} className="rounded-2xl border border-blue-100 bg-blue-50 px-4 py-3 text-left text-sm font-medium text-royal active:bg-blue-100">{c}</button>
              ))}
            </div>
          </div>
        )}
        {initial.length > 0 && (
          <div className="text-center">
            <button type="button" onClick={() => setShowEarlier((v) => !v)} className="rounded-full border border-slate-200 px-4 py-1.5 text-xs font-semibold text-slate-500">
              {showEarlier ? 'Hide earlier chat' : `Show earlier chat (${initial.length})`}
            </button>
          </div>
        )}
        {showEarlier && initial.map((m) => bubble(m))}
        {showEarlier && msgs.length > 0 && <p className="text-center text-xs text-slate-400">Today</p>}
        {msgs.map((m) => bubble(m))}
        {exhausted && !busy && (
          <div className="rounded-2xl bg-royal p-4 text-white">
            <p className="font-semibold">That was your {freeLimit === 1 ? 'free chat' : `${freeLimit}${' '}free chats`} this month.</p>
            <p className="mt-1 text-sm text-blue-100">Keep the coaching going — one debt paid can cover it.</p>
            <a href="/plans" className="mt-3 block rounded-xl bg-white px-3 py-3 text-center font-semibold text-royal">
              Upgrade to Starter (₦10,000/mo) for Unlimited CFO Chat
            </a>
          </div>
        )}
        <div ref={end} />
      </div>

      {notice === 'slow' && <p className="px-4 pb-1 text-xs text-alert">Slow down a little — try again in a minute.</p>}
      {notice === 'fail' && <p className="px-4 pb-1 text-xs text-alert" role="alert">The advisor is busy right now. Your message wasn’t counted — please try again in a minute.</p>}
      {left !== null && left > 0 && <p className="px-4 pb-1 text-xs text-slate-400">{left} free {left === 1 ? 'chat' : 'chats'} left this month ({tier === 'trial' ? 'trial' : 'free plan'})</p>}

      <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="flex items-end gap-2 border-t-2 border-slate-200 bg-slate-100 px-3 py-3 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]">
        <textarea value={input} disabled={exhausted} onChange={(e) => setInput(e.target.value)} rows={1} maxLength={2000} aria-label="Type your question for the advisor" placeholder={exhausted ? 'Upgrade to keep chatting' : 'Type your question here…'}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }}
          className="max-h-32 min-h-12 flex-1 resize-none rounded-2xl border-2 border-slate-300 bg-white px-4 py-3 text-base text-ink shadow-sm outline-none placeholder:text-slate-500 focus:border-accent focus:ring-4 focus:ring-blue-100" />
        <button disabled={busy || exhausted || !input.trim()} className="flex h-12 shrink-0 items-center gap-1.5 rounded-2xl bg-accent px-4 text-sm font-bold text-white disabled:opacity-40"><Send size={18} aria-hidden /> Send</button>
      </form>
    </div>
  );
}
