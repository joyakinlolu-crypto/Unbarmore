import { Lock } from 'lucide-react';
import { waLink } from '@/lib/format';

/** A feature this plan does not include: it says what it is, which plan has it, and one tap opens WhatsApp on the plans (never a dead, greyed-out control). */
export default function PaidLock({ title, plan, bot, children }: { title: string; plan: 'Starter and Growth' | 'Growth'; bot: string | null; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-mist p-4">
      <div className="flex items-center gap-2">
        <Lock size={14} className="text-slate-500" aria-hidden />
        <p className="text-sm font-semibold">{title}</p>
        <span className="ml-auto rounded-full bg-royal/10 px-2 py-0.5 text-[11px] font-semibold text-royal">{plan}</span>
      </div>
      <p className="text-sm text-slate-600">{children}</p>
      <a href={waLink(bot, 'PLANS')} target="_blank" rel="noopener" className="inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-semibold text-white">Unlock on WhatsApp</a>
    </div>
  );
}
