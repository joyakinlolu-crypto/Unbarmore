import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
const seen = vi.hoisted(() => ({ tiers: [] as string[][] }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const from = () => { const api: any = new Proxy({}, { get: (_t, k: string) => { if (k === 'then') return undefined; if (k === 'in') return (c: string, v: string[]) => { if (c === 'subscription_tier') seen.tiers.push(v); return api; }; if (k === 'lte' || k === 'limit') return () => Promise.resolve({ data: [] }); return () => api; } }); return api; };
  return { ...real, db: { from } };
});

import { runRenewalReminders } from '../flows/renewal.js';

describe('renewal reminders look for every paid plan, Lite included', () => {
  it('asks for lite, starter and growth shops that are about to renew', async () => {
    await runRenewalReminders(Date.now(), null);
    expect(seen.tiers).toHaveLength(1); expect([...seen.tiers[0]!].sort()).toEqual(['growth_15k', 'lite', 'starter_5k']);
  });
});
