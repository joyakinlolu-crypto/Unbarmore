/** Lite on the website: invisible while off, three honest cards when on, and a Lite shop never sees a control Lite does not have. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.GEMINI_API_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const st = vi.hoisted(() => ({ tier: 'free_limited' as string }));
vi.mock('@/lib/auth', () => ({
  READ_ONLY_MESSAGE: 'ro',
  requireSession: async () => ({ business: { id: 'b1', name: 'Acenook', owner_phone: '2348000000001', rc_number: null, studio_theme: 'clean_minimalist', subscription_tier: st.tier, billing_cycle: 'monthly', subscription_expires_at: '2027-01-01T00:00:00Z', trial_ends_at: '2026-12-20T00:00:00Z', referral_code: 'UNBAR-TEST', referral_wallet_ngn: 0, google_sheet_id: null, logo_url: null } }),
}));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/supabase', () => { const chain: any = new Proxy({}, { get: (_t, p: string) => (p === 'then' ? (res: any) => res({ data: null, error: null, count: 0 }) : () => chain) }); return { db: { from: () => chain, rpc: async () => ({ data: null, error: null }) } }; });
vi.mock('@/components/InstallCard', () => ({ default: () => null }));
vi.mock('@/components/DevicesCard', () => ({ default: () => null }));
vi.mock('@/components/PushPrompt', () => ({ default: () => null }));
vi.mock('@/components/LogoutButton', () => ({ default: () => null }));

import PaidFeaturesCard from '@/components/PaidFeaturesCard';
import { LITE_FEATURES, PAID_FEATURES } from '@/lib/pricing';

afterEach(() => { delete process.env.NEXT_PUBLIC_LITE_ENABLED; });
const landing = async () => { const { default: Page } = await import('@/app/page'); return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) } as never)); };
const settings = async (tier: string) => { st.tier = tier; const { default: Settings } = await import('@/app/(app)/settings/page'); return renderToStaticMarkup(await Settings()); };
const card = () => renderToStaticMarkup(<PaidFeaturesCard bot="2348000000000" onTrial={false} />);

describe('Lite OFF: the website is exactly as before', () => {
  it('pricing page has two plans and no Lite', async () => {
    const h = await landing(); expect(h).not.toMatch(/Lite|Recommended/); expect(h).toContain('Start free, then choose Starter');
  });
  it('unlock card has two groups, every Starter line still listed', () => {
    const h = card(); expect(h).not.toContain('Lite'); for (const f of PAID_FEATURES) expect(h).toContain(f.title);
  });
});

describe('Lite ON', () => {
  it('pricing page shows three cards, Starter marked Recommended, Lite says what it lacks', async () => {
    process.env.NEXT_PUBLIC_LITE_ENABLED = 'true'; const h = await landing();
    expect(h).toContain('Start free, then choose Lite'); expect(h).toContain('Recommended'); expect(h).toContain('₦5,000'); expect(h).toContain('₦50,000/year');
    expect(h).toContain('No sales videos, no Sunday report and no brand colour'); expect(h).toContain('%23web-lite');
  });
  it('unlock card adds the Lite group and Starter stops repeating what Lite has', () => {
    process.env.NEXT_PUBLIC_LITE_ENABLED = 'true'; const h = card();
    expect(h).toContain('Lite · ₦5,000 a month'); expect(h).toContain('everything in Lite, plus');
    for (const f of LITE_FEATURES) expect(h).toContain(f.title.replace('&', '&amp;'));
    expect(h.match(/Unlimited entries/g)).toHaveLength(1);        // listed once (under Lite), not twice
    expect(h.match(/aria-label="Paid plan"/g)).toHaveLength(LITE_FEATURES.length + PAID_FEATURES.length - 4);
  });
});

describe('a shop that is ON Lite', () => {
  it('sees the video theme as a lock (Lite has no themes), and the Starter upgrade path', async () => {
    const h = await settings('lite');
    expect(h).toContain('Video studio theme'); expect(h).not.toContain('type="radio"'); expect(h).toContain('Lite'); expect(h).not.toContain('What a paid plan unlocks');
  });
});
