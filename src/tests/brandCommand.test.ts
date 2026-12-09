import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
  return { updateBusiness: vi.fn(), alertAdmin: vi.fn() };
});
vi.mock('../db/supabase.js', async (orig) => ({ ...(await orig<typeof import('../db/supabase.js')>()), updateBusiness: m.updateBusiness }));
vi.mock('../lib/alerts.js', async (orig) => ({ ...(await orig<typeof import('../lib/alerts.js')>()), alertAdmin: m.alertAdmin }));
import { brandColourReply } from '../flows/brandColour.js';
import { parseBrandCommand } from '../lib/brandColour.js';

const actor = (tier: string, brand_color: string | null = null) => ({ phone: '2348000000001', isStaff: false, business: { id: 'b1', subscription_tier: tier, brand_color } }) as never;
const say = async (a: never, text: string) => JSON.stringify((await brandColourReply(a, parseBrandCommand(text)!)).toPayload());
beforeEach(() => { m.updateBusiness.mockReset().mockResolvedValue(undefined); m.alertAdmin.mockReset(); });

describe('BRAND COLOUR on a paid plan', () => {
  it('sets the colour, says which one, and what it applies to (and what it does not)', async () => {
    const t = await say(actor('starter_5k'), 'Set brand color royal blue');
    expect(m.updateBusiness).toHaveBeenCalledWith('b1', { brand_color: 'royal_blue' });
    expect(t).toContain('Your brand colour is now *royal blue*'); expect(t).toContain('receipts, invoices and template flyers'); expect(t).toContain('AI-designed flyers and videos keep their own look');
  });
  it('works the same on Growth', async () => { await say(actor('growth_15k'), 'brand colour gold'); expect(m.updateBusiness).toHaveBeenCalledWith('b1', { brand_color: 'gold' }); });
  it('RESET goes back to the default green by clearing the choice', async () => {
    const t = await say(actor('starter_5k', 'navy'), 'brand colour reset');
    expect(m.updateBusiness).toHaveBeenCalledWith('b1', { brand_color: null }); expect(t).toContain('back to the default green');
  });
  it('with no colour named it shows the current one and the nine choices, and changes nothing', async () => {
    const t = await say(actor('starter_5k', 'navy'), 'BRAND COLOUR');
    expect(t).toContain('Your brand colour is *navy*'); expect(t).toContain('royal blue, navy, gold, red, green, wine, orange, purple, black'); expect(m.updateBusiness).not.toHaveBeenCalled();
  });
  it('an unknown colour is not saved: it lists the choices', async () => {
    const t = await say(actor('starter_5k'), 'brand colour pink');
    expect(t).toContain("I don't have a colour called"); expect(t).toContain('royal blue'); expect(m.updateBusiness).not.toHaveBeenCalled();
  });
  it('if saving fails (for example migration 038 is not applied) the owner is told plainly, the admin is alerted, and documents stay as they are', async () => {
    m.updateBusiness.mockRejectedValue(new Error('column "brand_color" does not exist'));
    const t = await say(actor('starter_5k'), 'brand colour red');
    expect(t).toContain('I could not save your brand colour just now'); expect(m.alertAdmin).toHaveBeenCalledTimes(1);
  });
});

describe('BRAND COLOUR on the trial and the free plan', () => {
  for (const tier of ['trial', 'free_limited', 'boost']) {
    it(`${tier}: explains it is a Starter and Growth feature, saves nothing, offers the plans, and mentions the per-flyer colour`, async () => {
      const t = await say(actor(tier), 'Set brand color royal blue');
      expect(m.updateBusiness).not.toHaveBeenCalled();
      expect(t).toContain('on *Starter* (₦10,000/month) and *Growth*'); expect(t).toContain('stay green'); expect(t).toContain('flyer Ankara gown 15k navy'); expect(t).toContain('"id":"PLANS"');
    });
  }
});
