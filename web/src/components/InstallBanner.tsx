'use client';
import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { useInstall } from '@/lib/installPrompt';

const KEY = 'unb_install_dismissed';

/** A one-line nudge at the top. The permanent place to install is Settings → "Put Unbarmore on your phone". */
export default function InstallBanner() {
  const inst = useInstall();
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => { try { setDismissed(!!localStorage.getItem(KEY)); } catch { setDismissed(false); } }, []);
  const dismiss = () => { setDismissed(true); try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ } };
  if (!inst.ready || dismissed || inst.standalone || (!inst.ios && !inst.canPrompt)) return null;
  return (
    <div className="mx-3 mt-3 flex items-center gap-3 rounded-2xl bg-accent p-3 text-white shadow-lg" role="region" aria-label="Install app">
      <Download size={20} className="shrink-0" />
      <p className="flex-1 text-sm leading-snug">
        {inst.ios ? <>Tap <b>Share</b> then <b>Add to Home Screen</b> to open Unbarmore like an app.</> : <>Add Unbarmore to your Home Screen — opens instantly, even on weak network.</>}
      </p>
      {inst.canPrompt && <button onClick={async () => { await inst.prompt(); dismiss(); }} className="rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-royal">Add</button>}
      <button onClick={dismiss} aria-label="Dismiss" className="p-1"><X size={18} /></button>
    </div>
  );
}
