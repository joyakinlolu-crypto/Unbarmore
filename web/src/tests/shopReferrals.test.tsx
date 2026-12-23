import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
const st = vi.hoisted(() => ({
  businesses: [] as Record<string, unknown>[], transactions: [] as Record<string, unknown>[], summary: null as null | Record<string, unknown>, rpcs: [] as string[], counts: {} as Record<string, number>,
  session: { business: { id: 'b1', name: 'Joy Fabrics', referral_code: 'UNBAR-AB23', referral_wallet_ngn: '0' }, readOnly: false } as Record<string, unknown>,
}));
vi.mock('@/lib/supabase', () => ({
  db: {
    rpc: async (name: string) => { st.rpcs.push(name); return { data: name === 'referral_summary' ? st.summary : null }; },
    from: (table: string) => {
      const f: Record<string, unknown> = {}; let head = false;
      const c: any = new Proxy({}, { get: (_t, k: string) => {
        if (k === 'then') return (res: (v: unknown) => void) => res(head ? { count: st.counts[`${table}:${Object.keys(f).join(',')}`] ?? 0, error: null } : { data: table === 'businesses' ? st.businesses : st.transactions, error: null });
        return (...a: unknown[]) => { if (k === 'select' && (a[1] as { head?: boolean } | undefined)?.head) head = true; if (k === 'eq') f[a[0] as string] = a[1]; return c; };
      } });
      return c;
    },
  },
}));
vi.mock('@/lib/auth', () => ({ requireSession: async () => st.session }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000', waLink: (n: string, t: string) => `https://wa.me/${n}?text=${encodeURIComponent(t)}` }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import ReferCard from '@/components/ReferCard';
import Referrals from '@/app/(app)/referrals/page';
import { loadReferralCard, referredStatus } from '@/lib/referredShops';
import { onboardingSteps } from '@/lib/progress';
import { referralLink, shareText } from '@/lib/shareText';

const FUTURE = new Date(Date.now() + 5 * 86_400_000).toISOString();
beforeEach(() => {
  st.rpcs.length = 0; st.summary = { available: 3000, pending: 1500, withdrawn: 2000, payout_pending: 0, disputed: 0, reversed: 0, review: 0, held: [] };
  st.businesses = [
    { id: 'x1', name: 'Kemi Stores', referral_reward_paid: true, subscription_tier: 'starter_5k', subscription_expires_at: FUTURE },
    { id: 'x2', name: 'Bola Shop', referral_reward_paid: false, subscription_tier: 'trial', subscription_expires_at: null },
    { id: 'x3', name: 'Tunde Fabrics', referral_reward_paid: false, subscription_tier: 'trial', subscription_expires_at: null },
  ];
  st.transactions = [{ business_id: 'x2' }]; st.counts = {};
});

describe('where a shop you brought has got to', () => {
  it('paid beats using it beats joined; a payer who has lapsed still counts as paid (the reward was earned)', () => {
    expect(referredStatus({ rewardPaid: true, paidNow: false, hasEntries: false })).toBe('paid'); expect(referredStatus({ rewardPaid: false, paidNow: true, hasEntries: false })).toBe('paid');
    expect(referredStatus({ rewardPaid: false, paidNow: false, hasEntries: true })).toBe('using'); expect(referredStatus({ rewardPaid: false, paidNow: false, hasEntries: false })).toBe('joined');
  });
  it('loads only names and a status (never sales or amounts), releases due rewards first, and adds up what was earned', async () => {
    const d = await loadReferralCard('b1', 0);
    expect(st.rpcs[0]).toBe('release_due_referral_rewards');
    expect(d.shops).toEqual([{ name: 'Kemi Stores', status: 'paid' }, { name: 'Bola Shop', status: 'using' }, { name: 'Tunde Fabrics', status: 'joined' }]);
    expect(d).toMatchObject({ brought: 3, paid: 1, wallet: 3000, earned: 6500 });
  });
  it('without migration 033 (no summary) it falls back to the wallet column and still lists the shops', async () => {
    st.summary = null; const d = await loadReferralCard('b1', 1200); expect(d).toMatchObject({ brought: 3, wallet: 1200, earned: 1200 });
  });
  it('nobody brought yet: empty list, no second query for activity', async () => {
    st.businesses = []; const d = await loadReferralCard('b1', 0); expect(d.shops).toEqual([]); expect(d.brought).toBe(0);
  });
});

describe('the Refer and earn card on the Overview', () => {
  it('nobody brought yet: says what you earn and offers the share button; the link opens WhatsApp with the message already typed', () => {
    const url = `https://wa.me/?text=${encodeURIComponent(shareText('english', referralLink('2348000000000', 'UNBAR-AB23')))}`;
    const h = renderToStaticMarkup(<ReferCard brought={0} paid={0} earned={0} shareUrl={url} />);
    for (const w of ['Earn cash: bring a shop owner', 'up to 30% of its first payment', 'Share on WhatsApp', 'More ways to share']) expect(h, w).toContain(w);
    expect(h).toContain(`href="${url.replace(/&/g, '&amp;')}"`); expect(h).toContain('href="/referrals"');
  });
  it('after some joined: says how many, how many paid and what was earned, and the second button asks who joined', () => {
    const h = renderToStaticMarkup(<ReferCard brought={3} paid={1} earned={6500} shareUrl="https://wa.me/?text=x" />);
    expect(h).toContain('3 shops'); expect(h).toContain('>1</b> paid'); expect(h).toContain('₦6,500'); expect(h).toContain('See who joined'); expect(h).not.toContain('More ways to share');
    expect(renderToStaticMarkup(<ReferCard brought={1} paid={0} earned={0} shareUrl="x" />)).toContain('1 shop</b>');
  });
});

describe('the Refer and earn page', () => {
  it('shows the numbers, all four messages with the shop\'s own link, Share and Copy for each, and the shops brought with a plain status', async () => {
    const h = renderToStaticMarkup(await Referrals());
    for (const w of ['Refer and earn', 'Shops you brought', 'Of those, paid', '₦6,500', 'Ready to withdraw', '₦3,000', 'Kemi Stores', '✅ Paid', '🟢 Using it', 'Bola Shop', '⏳ Joined', 'Tunde Fabrics', 'Wallet and cash out', 'href="/settings#referral"', 'UNBAR-AB23']) expect(h, w).toContain(w);
    for (const l of ['English', 'Pidgin', 'Yoruba', 'To a friend']) expect(h, l).toContain(l);
    expect((h.match(/Share on WhatsApp/g) ?? []).length).toBe(4); expect((h.match(/>Copy</g) ?? []).length).toBe(4);
    expect(h).toContain(encodeURIComponent(shareText('pidgin', referralLink('2348000000000', 'UNBAR-AB23')))); expect(h).toContain('Ọjọ́ mẹ́rìnlá gbako loni');
    expect(h).toContain('never their sales or what they paid');
  });
  it('nobody brought yet: a friendly line, not an empty box', async () => {
    st.businesses = []; const h = renderToStaticMarkup(await Referrals()); expect(h).toContain('No one yet. Post your message above');
  });
});

describe('the getting-started checklist', () => {
  it('ends with "Tell one shop owner about Unbarmore", which opens the Refer page and ticks once a shop has signed up through you', async () => {
    let steps = await onboardingSteps('b1', 0, '2348000000000'); const last = steps.at(-1)!;
    expect(last).toMatchObject({ id: 'refer', done: false, title: 'Tell one shop owner about Unbarmore', href: '/referrals' });
    st.counts = { 'businesses:referred_by_business_id': 2 }; steps = await onboardingSteps('b1', 0, '2348000000000'); expect(steps.at(-1)!.done).toBe(true);
  });
});
