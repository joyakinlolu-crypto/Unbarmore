import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.GEMINI_API_KEY = 'x'; process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const st = vi.hoisted(() => ({ tier: 'free_limited' as string, sheet: null as string | null }));
vi.mock('@/lib/auth', () => ({
  READ_ONLY_MESSAGE: 'ro',
  requireSession: async () => ({ business: { id: 'b1', name: 'Acenook', owner_phone: '2348000000001', rc_number: null, studio_theme: 'clean_minimalist', subscription_tier: st.tier, billing_cycle: 'monthly', subscription_expires_at: '2027-01-01T00:00:00Z', trial_ends_at: '2026-12-20T00:00:00Z', referral_code: 'UNBAR-TEST', referral_wallet_ngn: 0, google_sheet_id: st.sheet, logo_url: null } }),
}));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));
vi.mock('@/lib/supabase', () => { const chain: any = new Proxy({}, { get: (_t, p: string) => (p === 'then' ? (res: any) => res({ data: null, error: null, count: 0 }) : () => chain) }); return { db: { from: () => chain, rpc: async () => ({ data: null, error: null }) } }; });
vi.mock('@/components/InstallCard', () => ({ default: () => null }));
vi.mock('@/components/DevicesCard', () => ({ default: () => null }));
vi.mock('@/components/PushPrompt', () => ({ default: () => null }));
vi.mock('@/components/LogoutButton', () => ({ default: () => null }));

import PaidFeaturesCard from '@/components/PaidFeaturesCard';
import PaidLock from '@/components/PaidLock';
import { PAID_FEATURES } from '@/lib/pricing';

const settings = async (tier: string, sheet: string | null = null) => {
  st.tier = tier; st.sheet = sheet;
  const { default: Settings } = await import('@/app/(app)/settings/page');
  return renderToStaticMarkup(await Settings());
};

describe('a locked feature always explains itself and offers the way in', () => {
  it('the lock names the plan that has it and opens the plans in WhatsApp', () => {
    const html = renderToStaticMarkup(<PaidLock title="Your own live spreadsheet" plan="Growth" bot="2348000000000">Every entry goes to your sheet.</PaidLock>);
    expect(html).toContain('Your own live spreadsheet'); expect(html).toContain('>Growth<'); expect(html).toContain('href="https://wa.me/2348000000000?text=PLANS"'); expect(html).toContain('Unlock on WhatsApp');
  });
  it('the unlock list shows every paid feature with a lock, its plan and what the free plan gets, with real prices and one button to the plans', () => {
    const html = renderToStaticMarkup(<PaidFeaturesCard bot="2348000000000" onTrial={false} />);
    for (const f of PAID_FEATURES) expect(html).toContain(f.title.replace('&', '&amp;'));
    expect(html.match(/aria-label="Paid plan"/g)).toHaveLength(PAID_FEATURES.length);
    expect(html).toContain('Starter · ₦10,000 a month'); expect(html).toContain('Growth (everything in Starter, plus) · ₦25,000 a month');
    expect(html).toContain('The free plan keeps 60 entries a month.'); expect(html).toContain('See the plans on WhatsApp'); expect(html).toContain('text=PLANS');
  });
  it('a trial shop is told some of it is already in the trial, not that it is all locked', () => {
    expect(renderToStaticMarkup(<PaidFeaturesCard bot={null} onTrial />)).toContain('Some of these are in your free trial');
    expect(renderToStaticMarkup(<PaidFeaturesCard bot={null} onTrial={false} />)).not.toContain('Some of these are in your free trial');
  });
});

describe('Settings, by plan', () => {
  it('free plan: the theme is a lock, Google Sheets is a lock with a button, and the whole list of what a plan unlocks is there', async () => {
    const html = await settings('free_limited');
    expect(html).toContain('Video studio theme'); expect(html).toContain('Your own live spreadsheet'); expect(html).toContain('What a paid plan unlocks');
    expect(html).not.toContain('type="radio"'); expect(html).not.toContain('Available on the Growth plan.');
    expect((html.match(/Unlock on WhatsApp/g) ?? []).length).toBe(2);
  });
  it('trial: themes are real options (the trial has them); the list and the Sheets lock are still shown', async () => {
    const html = await settings('trial');
    expect(html.match(/type="radio"/g)).toHaveLength(3); expect(html).toContain('Some of these are in your free trial'); expect(html).toContain('Your own live spreadsheet');
  });
  it('Starter: no unlock list, themes selectable, only the Growth-only lock (Sheets) remains', async () => {
    const html = await settings('starter_5k');
    expect(html).not.toContain('What a paid plan unlocks'); expect(html.match(/type="radio"/g)).toHaveLength(3); expect(html).toContain('Your own live spreadsheet'); expect(html.match(/Unlock on WhatsApp/g)).toHaveLength(1);
  });
  it('Growth: nothing is locked, and a connected sheet says so', async () => {
    const html = await settings('growth_15k', 'sheet1');
    expect(html).not.toContain('What a paid plan unlocks'); expect(html).not.toContain('Unlock on WhatsApp'); expect(html).toContain('Connected');
  });
});

describe('the promises are true', () => {
  it('the unlock list has no empty title or detail and names only Starter or Growth', () => {
    for (const f of PAID_FEATURES) { expect(f.title.length).toBeGreaterThan(5); expect(f.detail.length).toBeGreaterThan(10); expect(['Starter', 'Growth']).toContain(f.plan); }
  });
});
