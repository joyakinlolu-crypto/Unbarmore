/**
 * A failed photo batch is now retried, and a retry of an AI poster takes the video credit again. So every failure after the credit was taken
 * (not only "the AI returned nothing") must give it back exactly once. MOCK-BASED: the credit wallet, the image model and storage are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

const m = vi.hoisted(() => ({
  consume: vi.fn(), refund: vi.fn(), upload: vi.fn(), signed: vi.fn(), poster: vi.fn(), fit: vi.fn(),
}));
vi.mock('../db/supabase.js', async (orig) => ({ ...(await orig<typeof import('../db/supabase.js')>()), consumeVideoCredit: m.consume, refundVideoCredit: m.refund, uploadFile: m.upload, signedUrl: m.signed }));
vi.mock('../services/imageStudio.js', async (orig) => ({ ...(await orig<typeof import('../services/imageStudio.js')>()), aiPoster: m.poster }));
vi.mock('../services/flyerStudio.js', async (orig) => ({ ...(await orig<typeof import('../services/flyerStudio.js')>()), fitPoster: m.fit }));

import { aiPosterReply } from '../flows/flyer.js';

const actor = { phone: '2349000000401', business: { id: 'b1', name: 'Ada Fabrics', owner_phone: '2349000000401' } } as never;
const photo = { data: Buffer.from('x'), mimeType: 'image/jpeg' };

beforeEach(() => {
  Object.values(m).forEach((f) => f.mockReset());
  m.consume.mockResolvedValue(true); m.refund.mockResolvedValue(undefined);
  m.poster.mockResolvedValue({ data: Buffer.from('p'), mimeType: 'image/png' });
  m.fit.mockResolvedValue(Buffer.from('f')); m.upload.mockResolvedValue('path'); m.signed.mockResolvedValue('https://signed');
});

describe('AI poster credit', () => {
  it('a normal poster takes one credit and gives nothing back', async () => {
    await aiPosterReply(actor, photo, 'AI flyer gele 5k');
    expect(m.consume).toHaveBeenCalledTimes(1); expect(m.refund).not.toHaveBeenCalled();
  });
  it('the AI returning nothing gives the credit back once (unchanged behaviour)', async () => {
    m.poster.mockResolvedValue(null);
    const r = await aiPosterReply(actor, photo, 'AI flyer gele 5k');
    expect(JSON.stringify(r)).toMatch(/given your credit back/);
    expect(m.refund).toHaveBeenCalledTimes(1);
  });
  for (const [name, arrange] of [
    ['fitting the poster throws', () => m.fit.mockRejectedValue(new Error('sharp failed'))],
    ['the upload throws', () => m.upload.mockRejectedValue(new Error('storage down'))],
    ['signing the link throws', () => m.signed.mockRejectedValue(new Error('sign failed'))],
  ] as const) {
    it(`${name}: the credit is given back exactly once and the error still reaches the queue`, async () => {
      arrange();
      await expect(aiPosterReply(actor, photo, 'AI flyer gele 5k')).rejects.toThrow();
      expect(m.refund).toHaveBeenCalledTimes(1);
    });
  }
  it('a retry after a failure takes a credit again and gives it back again: the balance never drifts', async () => {
    m.upload.mockRejectedValueOnce(new Error('storage down'));
    await expect(aiPosterReply(actor, photo, 'AI flyer gele 5k')).rejects.toThrow();
    await aiPosterReply(actor, photo, 'AI flyer gele 5k');                    // the retry succeeds
    expect(m.consume).toHaveBeenCalledTimes(2); expect(m.refund).toHaveBeenCalledTimes(1);   // net: one credit spent for one poster
  });
  it('a refund that itself fails does not hide the original error', async () => {
    m.upload.mockRejectedValue(new Error('storage down')); m.refund.mockRejectedValue(new Error('db down'));
    await expect(aiPosterReply(actor, photo, 'AI flyer gele 5k')).rejects.toThrow('storage down');
  });
  it('without a name and price it still asks first and spends nothing', async () => {
    await aiPosterReply(actor, photo, 'AI flyer');
    expect(m.consume).not.toHaveBeenCalled();
  });
});
