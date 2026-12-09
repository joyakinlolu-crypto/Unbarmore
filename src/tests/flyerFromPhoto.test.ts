import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
  return { downloadMedia: vi.fn(), uploadFile: vi.fn(), setSession: vi.fn(), flyerReply: vi.fn(), aiPosterReply: vi.fn() };
});
vi.mock('../services/whatsapp.js', async (orig) => ({ ...(await orig<typeof import('../services/whatsapp.js')>()), downloadMedia: m.downloadMedia }));
vi.mock('../db/supabase.js', async (orig) => ({ ...(await orig<typeof import('../db/supabase.js')>()), uploadFile: m.uploadFile, setSession: m.setSession }));
vi.mock('../flows/flyer.js', async (orig) => ({ ...(await orig<typeof import('../flows/flyer.js')>()), flyerReply: m.flyerReply, aiPosterReply: m.aiPosterReply }));
import { flyerFromRememberedPhoto, photoNextStepReply } from '../flows/flyerFromPhoto.js';
import { FLYER_HELP } from '../flows/flyer.js';
import { reply } from '../services/whatsapp.js';
import { recallPhoto, rememberPhoto, type KV } from '../lib/lastPhoto.js';

const store = new Map<string, string>();
const sets = new Map<string, Set<string>>();
const kv = { async sadd(k: string, v: string) { const s = sets.get(k) ?? new Set(); const had = s.has(v); s.add(v); sets.set(k, s); return had ? 0 : 1; }, async srem(k: string, v: string) { return sets.get(k)?.delete(v) ? 1 : 0; }, async scard(k: string) { return sets.get(k)?.size ?? 0; },
  async get(k: string) { return store.get(k) ?? null; }, async set(k: string, v: unknown) { store.set(k, String(v)); return 'OK'; }, async del(k: string) { store.delete(k); return 1; },
  async incr(k: string) { const n = Number(store.get(k) ?? 0) + 1; store.set(k, String(n)); return n; }, async decr(k: string) { const n = Number(store.get(k) ?? 0) - 1; store.set(k, String(n)); return n; },
  async eval() { return 1; }, async expire() { return 1; } } as unknown as KV;
const actor = { phone: '2348032241926', isStaff: false, business: { id: 'b1', name: 'Bareeju Farms', subscription_tier: 'trial' } } as never;
const text = (r: { toPayload(): unknown }) => JSON.stringify(r.toPayload());
const PHOTO = { data: Buffer.from('jpeg'), mimeType: 'image/jpeg' };

beforeEach(async () => {
  store.clear(); sets.clear(); Object.values(m).forEach((f) => f.mockReset());
  m.downloadMedia.mockResolvedValue(PHOTO); m.uploadFile.mockResolvedValue('b1/flyers/p.jpg'); m.setSession.mockResolvedValue(undefined);
  m.flyerReply.mockImplementation(async () => reply('2348032241926').image('https://signed/f.png').text('🖼️ *Premium palm oil* is ready.'));
  m.aiPosterReply.mockImplementation(async () => reply('2348032241926').image('https://signed/a.png').text('🎨 ready'));
  await rememberPhoto(kv, '2348032241926', { mediaId: 'MID1', mime: 'image/jpeg' });
});

describe('"make flyer" typed AFTER the photo was sent on its own', () => {
  it('with the name and price in the text: makes the flyer from the photo it already has, and says so', async () => {
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer. Premium Non smelly palm oil 4k per lit', kv, 'scope1');
    expect(m.downloadMedia).toHaveBeenCalledWith('MID1');
    expect(m.flyerReply).toHaveBeenCalledTimes(1);
    expect(m.flyerReply.mock.calls[0]![1]).toBe(PHOTO.data);
    expect(m.flyerReply.mock.calls[0]![2]).toMatch(/palm oil/i);
    expect(text(r)).toContain('I used the photo you sent a few minutes ago');
    expect(await recallPhoto(kv, '2348032241926')).not.toBeNull();        // a second look (for example SALE) from the same photo is still possible for the 10 minutes
  });
  it('when the reply is "you have used your flyers" (no picture), the "I used your photo" note is NOT added', async () => {
    m.flyerReply.mockResolvedValue(reply('2348032241926').text('🖼️ You have used your 3 free flyers.'));
    expect(text(await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, 'sx'))).not.toContain('I used the photo');
  });
  it('with no name or price ("Make flyer with this."): keeps the photo and asks for them, in the same step a captioned photo uses', async () => {
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer with this.', kv, 'scope2');
    expect(m.flyerReply).not.toHaveBeenCalled();
    expect(m.uploadFile).toHaveBeenCalledWith('raw-images', expect.stringContaining('b1/flyers/pending-'), PHOTO.data, 'image/jpeg');
    expect(m.setSession).toHaveBeenCalledWith('2348032241926', 'AWAITING_FLYER_INFO', expect.objectContaining({ path: 'b1/flyers/p.jpg' }));
    expect(text(r)).toContain('What is the product name and price?');
    expect(await recallPhoto(kv, '2348032241926')).toBeNull();               // now held by the waiting step
  });
  it('a colour named in the text is passed on (navy), the headline too (SALE)', async () => {
    await flyerFromRememberedPhoto(actor, 'make flyer Pure palm oil 4k sale navy', kv, 's');
    const [, , caption, palette, tag, auto] = m.flyerReply.mock.calls[0]!;
    expect(caption).toMatch(/palm oil/i); expect(palette).toBe(1); expect(tag).toBe('SALE'); expect(auto).toBe(false);
  });
  it('an AI flyer request uses the AI poster flow with the remembered photo', async () => {
    await flyerFromRememberedPhoto(actor, 'AI flyer Premium palm oil 4k', kv, 's');
    expect(m.aiPosterReply).toHaveBeenCalledTimes(1); expect(m.flyerReply).not.toHaveBeenCalled();
  });
  it('NO photo remembered: exactly the same how-to as before (nothing changes for someone with no photo yet)', async () => {
    store.clear();
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer with this.', kv, 's');
    expect(text(r)).toContain(JSON.stringify(FLYER_HELP[0]).slice(1, -1)); expect(m.downloadMedia).not.toHaveBeenCalled();
  });
  it('an old photo (over 10 minutes) is not used', async () => {
    store.clear(); await rememberPhoto(kv, '2348032241926', { mediaId: 'OLD', mime: 'image/jpeg' }, Date.now() - 11 * 60_000);
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, 's');
    expect(m.downloadMedia).not.toHaveBeenCalled(); expect(text(r)).toContain('Make a free');
  });
  it('if WhatsApp no longer gives the photo, say so kindly and forget it', async () => {
    m.downloadMedia.mockRejectedValue(new Error('media lookup failed 404'));
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, 's');
    expect(text(r)).toContain('I could not open that photo again'); expect(await recallPhoto(kv, '2348032241926')).toBeNull();
  });
  it('today\'s limit of pictures still applies', async () => {
    for (let i = 0; i < 10; i++) await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, `s${i}`);
    const r = await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, 's-over');
    expect(text(r)).toContain("You've made 10 pictures today");
  });
  it('a drawing that fails gives the picture back, and the error is not hidden', async () => {
    m.flyerReply.mockRejectedValue(new Error('render failed'));
    await expect(flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, 'sf')).rejects.toThrow('render failed');
    m.flyerReply.mockResolvedValue(reply('2348032241926').text('ok'));
    for (let i = 0; i < 10; i++) expect(text(await flyerFromRememberedPhoto(actor, 'Make flyer. Premium palm oil 4k', kv, `t${i}`))).not.toContain("You've made 10 pictures");
  });
});

describe('a photo sent on its own gets a useful answer, not a thank-you that goes nowhere', () => {
  it('says what can be done with it, with a one-tap flyer button', () => {
    const t = text(photoNextStepReply('2348032241926'));
    expect(t).toContain('Got your photo. What should I do with it?'); expect(t).toContain('flyer Ankara gown 15k'); expect(t).toContain('2 or 3 photos together'); expect(t).toContain('Transfer screenshot');
    expect(t).toContain('"id":"PHOTO:flyer"');
    expect(t).not.toContain('Anytime');
  });
});
