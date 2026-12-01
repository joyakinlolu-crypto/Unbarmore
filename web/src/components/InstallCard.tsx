'use client';
import { CheckCircle2, Download, Share } from 'lucide-react';
import { useInstall } from '@/lib/installPrompt';

/** Settings → install the app. Always available (the banner can be dismissed for good), and explains what each kind of phone needs. */
export default function InstallCard() {
  const i = useInstall();
  if (!i.ready) return <p className="text-sm text-slate-400">Checking…</p>;
  if (i.standalone) return <p className="flex items-center gap-2 text-sm text-profit"><CheckCircle2 size={16} /> You are using the app from your home screen.</p>;
  if (i.canPrompt) return (
    <div>
      <p className="mb-3 text-sm text-slate-500">One tap puts Unbarmore on your home screen. It opens straight to your dashboard, no link needed.</p>
      <button onClick={i.prompt} className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3 font-semibold text-white"><Download size={16} /> Add to home screen</button>
    </div>
  );
  if (i.ios) return (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
      <li>Open this page in <b>Safari</b> (not inside WhatsApp).</li>
      <li>Tap the <Share size={14} className="inline align-text-bottom" /> <b>Share</b> button, then <b>Add to Home Screen</b>.</li>
      <li>Open Unbarmore from your home screen. It will ask you to log in <b>once</b>: on the login page, open <i>“Using the app from your home screen?”</i>, then send <b>LOGIN</b> on WhatsApp, copy the link and paste it there.</li>
    </ol>
  );
  return <p className="text-sm text-slate-500">In your browser menu (⋮ or ⋯), choose <b>Install app</b> or <b>Add to Home screen</b>. If you do not see it, open this page in Chrome.</p>;
}
