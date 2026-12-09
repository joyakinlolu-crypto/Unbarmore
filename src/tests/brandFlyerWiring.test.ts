import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
  return { renderFlyer: vi.fn(), consumeFlyer: vi.fn(), uploadFile: vi.fn(), signedUrl: vi.fn() };
});
vi.mock('../services/flyer.js', async (orig) => ({ ...(await orig<typeof import('../services/flyer.js')>()), renderFlyer: m.renderFlyer }));
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: async () => null }));
vi.mock('../db/supabase.js', async (orig) => ({ ...(await orig<typeof import('../db/supabase.js')>()), consumeFlyer: m.consumeFlyer, uploadFile: m.uploadFile, signedUrl: m.signedUrl }));
import { flyerReply } from '../flows/flyer.js';

const actor = (tier: string, brand_color: string | null) => ({ phone: '2348000000001', isStaff: false, business: { id: 'b1', name: 'Bareeju Farms', subscription_tier: tier, brand_color, owner_phone: '2348000000001', sales_phone: null } }) as never;
const passed = () => m.renderFlyer.mock.calls[0]![0] as { brand?: { bg: string; accent: string } | null; autoTheme?: boolean; palette?: number };
beforeEach(() => { m.renderFlyer.mockReset().mockResolvedValue(Buffer.from('png')); m.consumeFlyer.mockReset().mockResolvedValue(true); m.uploadFile.mockReset().mockResolvedValue('p.png'); m.signedUrl.mockReset().mockResolvedValue('https://signed/p.png'); });

describe('the flyer a shop asks for', () => {
  it('Starter with royal blue and no colour named: the flyer gets the royal blue theme', async () => {
    await flyerReply(actor('starter_5k', 'royal_blue'), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true);
    expect(passed().brand).toMatchObject({ bg: '#0B2A78', accent: '#FBBF24' });
  });
  it('a colour NAMED for this flyer ("navy") wins over the saved brand colour', async () => {
    await flyerReply(actor('growth_15k', 'royal_blue'), Buffer.from('x'), 'flyer Honey 4500 navy', 1, undefined, false);
    expect(passed().brand ?? null).toBeNull(); expect(passed().palette).toBe(1);
  });
  it('trial or free shops never get the brand colour, even with a saved value', async () => {
    for (const tier of ['trial', 'free_limited', 'boost']) { m.renderFlyer.mockClear(); await flyerReply(actor(tier, 'royal_blue'), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true); expect(passed().brand ?? null, tier).toBeNull(); }
  });
  it('a paid shop that never chose a colour keeps the photo-picked theme (unchanged)', async () => {
    await flyerReply(actor('starter_5k', null), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true);
    expect(passed().brand ?? null).toBeNull(); expect(passed().autoTheme).toBe(true);
  });
});
