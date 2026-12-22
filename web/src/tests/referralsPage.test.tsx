import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const view = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/adminData', () => ({ loadReferrals: async () => view.current }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import Referrals from '@/app/admin/(console)/referrals/page';

const ref = (o: Record<string, unknown>) => ({ id: 'j', name: 'Joy Fabrics', brought: 3, paying: 2, earned: 5200, pending: 1500, available: 4700, withdrawn: 2000, payoutPending: 0, readyToCashOut: true, ...o });
const base = {
  now: 0, referrers: [ref({}), ref({ id: 'b', name: 'Bola Shop', brought: 1, paying: 1, earned: 1500, pending: 1500, available: 0, withdrawn: 0, readyToCashOut: false }), ref({ id: 'p', name: 'Pay Pending', brought: 0, paying: 0, earned: 3000, available: 3000, pending: 0, withdrawn: 0, payoutPending: 3000, readyToCashOut: false })],
  waiting: [{ id: 'w1', name: 'Kemi Stores', referrer: 'Joy Fabrics', tier: 'trial', trialDaysLeft: 5, ageDays: 9, status: 'habit', activeDays7: 5 }],
  results: { referred: { shops: 4, paid: 3, pct: 75 }, organic: { shops: 20, paid: 4, pct: 20 }, sharePct: 17 },
  owed: { pending: 3000, available: 7700, owed: 10700, paidOut: 2000, payoutPending: 3000 },
};

describe('the admin Referrals page', () => {
  it('shows who brings shops, who is ready to be paid, who asked, and who was referred but has not paid', async () => {
    view.current = base; const h = renderToStaticMarkup(await Referrals());
    for (const w of ['17% of all shops', '75% of referred shops', '₦10,700', '₦7,700 ready · ₦3,000 still waiting', '₦2,000', '₦3,000 being paid now', '75%', '3 of 4 paid', '20%', '4 of 20 paid',
      'Joy Fabrics', '3 brought · 2 paid · earned ₦5,200 · withdrawn ₦2,000', 'Bola Shop', '₦4,700 available · ₦1,500 still waiting', 'Payout asked for', '₦3,000 requested',
      'Kemi Stores', 'by Joy Fabrics · Trial · trial 5d left · daily habit · 9d old']) expect(h, w).toContain(w);
    expect(h).toContain('href="/admin/shops/j"');
    const ready = h.split('Ready to be paid')[1]!.split('Referred, not paying yet')[0]!;
    expect(ready).toContain('Joy Fabrics'); expect(ready).not.toContain('Bola Shop');           // Bola has nothing available; Pay Pending already asked
  });
  it('before anyone has referred anyone: friendly empty lines, no crash, no percentages made up', async () => {
    view.current = { now: 0, referrers: [], waiting: [], results: { referred: { shops: 0, paid: 0, pct: null }, organic: { shops: 3, paid: 0, pct: 0 }, sharePct: 0 }, owed: { pending: 0, available: 0, owed: 0, paidOut: 0, payoutPending: 0 } };
    const h = renderToStaticMarkup(await Referrals());
    for (const w of ['Nobody has brought a shop yet.', 'Nobody is waiting to cash out.', 'none yet', '0 of 3 paid']) expect(h, w).toContain(w);
    expect(h).not.toContain('Payout asked for');
  });
});
