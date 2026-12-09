import { describe, expect, it } from 'vitest';
import { forgetPhoto, LAST_PHOTO_TTL_S, recallPhoto, rememberPhoto, shouldKeepPhoto, type KV } from '../lib/lastPhoto.js';

const fake = (): KV & { m: Map<string, string>; ex: Map<string, number> } => {
  const m = new Map<string, string>(), ex = new Map<string, number>();
  return { m, ex, async get(k) { return m.get(k) ?? null; }, async set(k, v, _e, s) { m.set(k, v); ex.set(k, s); return 'OK'; }, async del(k) { m.delete(k); return 1; } };
};
const P = '2348032241926';

describe('the last photo is kept for a few minutes', () => {
  it('remembers only the media id and type (nothing is stored), for 10 minutes', async () => {
    const kv = fake(); await rememberPhoto(kv, P, { mediaId: 'MID1', mime: 'image/jpeg' }, 1_000);
    expect(kv.ex.get(`lastphoto:${P}`)).toBe(LAST_PHOTO_TTL_S); expect(LAST_PHOTO_TTL_S).toBe(600);
    expect(JSON.parse(kv.m.get(`lastphoto:${P}`)!)).toEqual({ mediaId: 'MID1', mime: 'image/jpeg', at: 1_000 });
    expect(await recallPhoto(kv, P, 2_000)).toMatchObject({ mediaId: 'MID1' });
  });
  it('a newer photo replaces the older one, and each person has their own', async () => {
    const kv = fake(); await rememberPhoto(kv, P, { mediaId: 'A', mime: 'image/jpeg' }); await rememberPhoto(kv, P, { mediaId: 'B', mime: 'image/png' }); await rememberPhoto(kv, '2348000000009', { mediaId: 'C', mime: 'image/jpeg' });
    expect((await recallPhoto(kv, P))?.mediaId).toBe('B'); expect((await recallPhoto(kv, '2348000000009'))?.mediaId).toBe('C');
  });
  it('after 10 minutes it is gone even if the store still has it', async () => {
    const kv = fake(); await rememberPhoto(kv, P, { mediaId: 'A', mime: 'image/jpeg' }, 0);
    expect(await recallPhoto(kv, P, 599_000)).not.toBeNull(); expect(await recallPhoto(kv, P, 601_000)).toBeNull();
  });
  it('forget removes it; nothing remembered, or damaged data, gives null and never throws', async () => {
    const kv = fake(); await rememberPhoto(kv, P, { mediaId: 'A', mime: 'image/jpeg' }); await forgetPhoto(kv, P);
    expect(await recallPhoto(kv, P)).toBeNull();
    kv.m.set(`lastphoto:${P}`, '{not json'); expect(await recallPhoto(kv, P)).toBeNull();
    kv.m.set(`lastphoto:${P}`, JSON.stringify({ mime: 'x' })); expect(await recallPhoto(kv, P)).toBeNull();
  });
});

describe('private paperwork is never kept', () => {
  it('a bank alert or a supplier receipt is not kept; a product photo or anything unclear is', () => {
    expect(shouldKeepPhoto({ intent: 'VERIFY_BANK_ALERT' })).toBe(false);
    expect(shouldKeepPhoto({ intent: 'ACKNOWLEDGE', bank_alert: { is_bank_alert: true } })).toBe(false);
    expect(shouldKeepPhoto({ intent: 'LOG_TRANSACTION', bank_alert: { is_supplier_receipt: true } })).toBe(false);
    expect(shouldKeepPhoto({ intent: 'ACKNOWLEDGE' })).toBe(true);
    expect(shouldKeepPhoto({ intent: 'OFF_TOPIC', bank_alert: { is_bank_alert: false, is_supplier_receipt: false } })).toBe(true);
  });
});
