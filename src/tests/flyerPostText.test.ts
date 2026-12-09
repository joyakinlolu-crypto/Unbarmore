import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
  return { renderFlyer: vi.fn(), consumeFlyer: vi.fn(), uploadFile: vi.fn(), signedUrl: vi.fn(), consumeVideoCredit: vi.fn(), aiPoster: vi.fn(), fitPoster: vi.fn() };
});
vi.mock('../services/flyer.js', async (orig) => ({ ...(await orig<typeof import('../services/flyer.js')>()), renderFlyer: m.renderFlyer }));
vi.mock('../services/flyerStudio.js', async (orig) => ({ ...(await orig<typeof import('../services/flyerStudio.js')>()), fitPoster: m.fitPoster }));
vi.mock('../services/imageStudio.js', async (orig) => ({ ...(await orig<typeof import('../services/imageStudio.js')>()), aiPoster: m.aiPoster }));
vi.mock('../flows/branding.js', async (orig) => ({ ...(await orig<typeof import('../flows/branding.js')>()), loadLogo: async () => null }));
vi.mock('../db/supabase.js', async (orig) => ({ ...(await orig<typeof import('../db/supabase.js')>()), consumeFlyer: m.consumeFlyer, uploadFile: m.uploadFile, signedUrl: m.signedUrl, consumeVideoCredit: m.consumeVideoCredit }));
import { aiPosterReply, flyerReply } from '../flows/flyer.js';
import { flyerPostText, headlineFor } from '../lib/flyerPost.js';

const biz = (tier: string) => ({ phone: '2348032241926', isStaff: false, business: { id: 'b1', name: 'Acenook Estate', subscription_tier: tier, brand_color: null, owner_phone: '2348032241926', sales_phone: null, referral_code: 'UNBAR-UH5K' } }) as never;
const payload = (r: { toPayload(): unknown }) => r.toPayload() as { type: string; image?: { caption?: string } };
const caption = (r: { toPayload(): unknown }) => payload(r).image?.caption ?? '';
const body = (r: { toPayload(): unknown }) => JSON.stringify(r.toPayload());

beforeEach(() => {
  m.renderFlyer.mockReset().mockResolvedValue(Buffer.from('png')); m.consumeFlyer.mockReset().mockResolvedValue(true); m.uploadFile.mockReset().mockResolvedValue('p.png'); m.signedUrl.mockReset().mockResolvedValue('https://signed/p.png');
  m.consumeVideoCredit.mockReset().mockResolvedValue(true); m.aiPoster.mockReset().mockResolvedValue({ data: Buffer.from('x') }); m.fitPoster.mockReset().mockResolvedValue(Buffer.from('png'));
});

describe('the words to post with a flyer', () => {
  it('product, price, how to order and a headline, built from what the owner gave', () => {
    const t = flyerPostText({ name: 'Premium Non smelly Palm oil', priceNgn: 4000, tag: undefined, shopPhone: '0803 224 1926', shopName: 'Acenook Estate' });
    expect(t).toBe('🔥 Available now!\n*Premium Non smelly Palm oil* — ₦4,000\n📲 Order on WhatsApp: 0803 224 1926');
  });
  it('the headline matches the look: SALE, NEW ARRIVAL, RESTOCK, or "Available now"', () => {
    expect([undefined, 'SALE', 'NEW ARRIVAL', 'NEW', 'BACK IN STOCK', 'RESTOCK'].map(headlineFor)).toEqual(['Available now', 'Flash sale', 'New arrival', 'New arrival', 'Back in stock', 'Back in stock']);
  });
  it('nothing is invented: no ratings, no "limited stock", no discount, no instructions', () => {
    const t = flyerPostText({ name: 'Honey', priceNgn: 4500, tag: 'SALE', shopPhone: '0803', shopName: 'X' });
    expect(t).not.toMatch(/limited|only \d|% off|discount|best|rated|guarantee|hold the caption|Post it/i);
  });
  it('with no phone saved it says to message the shop; with no price it leaves the price out', () => {
    expect(flyerPostText({ name: 'Honey', priceNgn: null, shopPhone: null, shopName: 'Acenook Estate' })).toBe('🔥 Available now!\n*Honey*\n📲 Message Acenook Estate on WhatsApp to order');
  });
  it('a free-plan flyer also carries the tappable Make-yours-free line, with the owner\'s code', () => {
    const t = flyerPostText({ name: 'Honey', priceNgn: 4500, shopPhone: '0803', shopName: 'X', promo: { botNumber: '2348000000000', referralCode: 'UNBAR-UH5K' } });
    expect(t).toContain('Made with Unbarmore. Make yours free: https://wa.me/2348000000000?text=Hi%20Unbarmore%20UNBAR-UH5K');
    expect(t.indexOf('Order on WhatsApp')).toBeLessThan(t.indexOf('Made with Unbarmore'));
  });
});

describe('the flyer message the owner receives', () => {
  it('is two messages: the flyer with the words to post as its caption, then the how-to (and the caption has no instructions in it)', async () => {
    const r = await flyerReply(biz('trial'), Buffer.from('x'), 'flyer Premium Non smelly Palm oil 4k', 0, undefined, true);
    expect(payload(r).type).toBe('image');
    expect(caption(r)).toContain('*Premium Non smelly Palm oil* — ₦4,000'); expect(caption(r)).toContain('Order on WhatsApp: 0803 224 1926'); expect(caption(r)).toContain('Available now');
    expect(caption(r)).not.toMatch(/is ready|Post it on|Other looks|hold the caption/);
    expect(r.followUps).toHaveLength(1);
    const f = body(r.followUps[0]!);
    expect(f).toContain('is ready. Post it on your WhatsApp Status now. The words above go with it: hold the caption to copy them.'); expect(f).toContain('Other looks'); expect(f).toContain('AI flyer');
  });
  it('the chosen look changes the headline (SALE → Flash sale)', async () => {
    const r = await flyerReply(biz('starter_5k'), Buffer.from('x'), 'flyer Honey 4500 sale', 0, 'SALE', true);
    expect(caption(r)).toContain('Flash sale');
  });
  it('trial and free flyers carry the tappable invitation; Growth flyers (no Unbarmore line on the picture) do not', async () => {
    expect(caption(await flyerReply(biz('trial'), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true))).toContain('Make yours free: https://wa.me/');
    expect(caption(await flyerReply(biz('growth_15k'), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true))).not.toContain('Make yours free');
  });
  it('the AI poster comes the same way: the poster with the words to post, then "check the spelling"', async () => {
    const r = await aiPosterReply(biz('starter_5k'), { data: Buffer.from('x'), mimeType: 'image/jpeg' }, 'AI flyer Premium Non smelly Palm oil 4k');
    expect(payload(r).type).toBe('image');
    expect(caption(r)).toContain('*Premium Non smelly Palm oil* — ₦4,000'); expect(caption(r)).not.toMatch(/Check the spelling|is ready/);
    expect(body(r.followUps[0]!)).toContain('Check the spelling and the price before you post it. The words above go with it');
  });
  it('a flyer that could not be made (limit reached) is still just one message', async () => {
    m.consumeFlyer.mockResolvedValue(false);
    const r = await flyerReply(biz('free_limited'), Buffer.from('x'), 'flyer Honey 4500', 0, undefined, true);
    expect(r.followUps).toHaveLength(0); expect(m.renderFlyer).not.toHaveBeenCalled();
  });
});
