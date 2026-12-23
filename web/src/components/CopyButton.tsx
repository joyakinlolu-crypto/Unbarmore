'use client';
import { useState } from 'react';

/** Copies a text to the clipboard (so it can be pasted onto a WhatsApp status), and says so. */
export default function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 2000); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); setDone(true); setTimeout(() => setDone(false), 2000); } catch { /* the Share button still works */ }
      document.body.removeChild(ta);
    }
  }
  return <button type="button" onClick={copy} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700" aria-live="polite">{done ? 'Copied ✓' : label}</button>;
}
