import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x', REDIS_URL: 'redis://localhost:6379' }); });
import { genai, writeVideoScript } from '../services/geminiBrain.js';

const calls: { config: { systemInstruction: string }; contents: { parts: Record<string, unknown>[] }[] }[] = [];
beforeEach(() => {
  calls.length = 0;
  vi.spyOn(genai.models, 'generateContent').mockImplementation((async (req: never) => {
    calls.push(req);
    return { text: JSON.stringify({ hook: 'Pure honey', voiceover: 'Premium honey, fifteen thousand naira. Message us on WhatsApp to order', captions: ['A', 'B', 'C'], pidgin: false }), usageMetadata: {} };
  }) as never);
});
const base = { businessName: 'Ace Nook', productName: 'Oyin Ado 500ml', priceNgn: 11000, deliveryInfo: null };
const textPart = () => JSON.parse(String(calls[0]!.contents[0]!.parts.find((p) => 'text' in p)!.text));

describe('the video script writer does not guess what the product is', () => {
  it('is told never to invent what a product is made of, is for or does, and not to promise a benefit it was not given', async () => {
    await writeVideoScript(base);
    const sys = calls[0]!.config.systemInstruction;
    expect(sys).toMatch(/NEVER guess what it is made of, what it is for or what it does/);
    expect(sys).toMatch(/skincare/);                       // named as a thing it must not say unless told
    expect(sys).not.toMatch(/one concrete benefit/);       // the old instruction that made it invent one
  });
  it('is shown the photo when there is one, so it can see a jar of honey instead of guessing from "Oyin Ado"', async () => {
    await writeVideoScript({ ...base, photo: { data: Buffer.from([1, 2, 3]), mimeType: 'image/jpeg' } });
    const inline = calls[0]!.contents[0]!.parts.find((p) => 'inlineData' in p) as { inlineData: { mimeType: string; data: string } };
    expect(inline.inlineData).toEqual({ mimeType: 'image/jpeg', data: Buffer.from([1, 2, 3]).toString('base64') });
  });
  it('sends no image when there is no photo, and passes the owner\'s own words as "about"', async () => {
    await writeVideoScript({ ...base, about: 'pure honey from Ado' });
    expect(calls[0]!.contents[0]!.parts.some((p) => 'inlineData' in p)).toBe(false);
    expect(textPart()).toMatchObject({ product: 'Oyin Ado 500ml', about: 'pure honey from Ado' });
    await writeVideoScript(base);
    expect(JSON.parse(String(calls[1]!.contents[0]!.parts.find((p) => 'text' in p)!.text)).about).toBeNull();
  });
});
