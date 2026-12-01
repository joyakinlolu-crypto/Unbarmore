/**
 * Building blocks of the idempotency work, against REAL Redis: the per-operation key sequence, "send at most once", and the per-operation counters.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
});
import { Redis } from 'ioredis';
import { currentOpScope, namedOpRef, nextOpRef, onFinalAttempt, withOpScope } from '../lib/opScope.js';
import { __sendOnceRedis, sendOnce } from '../lib/sendOnce.js';
import { dailyCount, uncountOnce } from '../lib/rateLimit.js';
import { countVideoToday, uncountVideoToday, videosToday } from '../lib/videoDaily.js';

const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
const rnd = () => Math.random().toString(36).slice(2, 10);
afterAll(async () => { await redis.quit(); await __sendOnceRedis().quit(); });

describe('operation keys (opScope)', () => {
  it('no scope → no key (an unscoped charge keeps the older behaviour)', () => { expect(nextOpRef('q:x')).toBeNull(); expect(namedOpRef('batch:1:tx')).toBeNull(); expect(currentOpScope()).toBeNull(); });
  it('the same work replays the same keys: a RETRY (a new run of the same scope) gets the keys of the first run', async () => {
    const run = () => withOpScope('msg:A', async () => [nextOpRef('q:ocr')!.op, nextOpRef('q:ocr')!.op, nextOpRef('flyer')!.op, nextOpRef('q:ocr')!.op]);
    const first = await run(), retry = await run();
    expect(first).toEqual(['msg:A:q:ocr:1', 'msg:A:q:ocr:2', 'msg:A:flyer:1', 'msg:A:q:ocr:3']);
    expect(retry).toEqual(first);
  });
  it('different scopes never share keys; concurrent scopes do not leak into each other', async () => {
    const [a, b] = await Promise.all([withOpScope('msg:A', async () => { await new Promise((r) => setTimeout(r, 20)); return nextOpRef('q')!.op; }), withOpScope('msg:B', async () => nextOpRef('q')!.op)]);
    expect(a).toBe('msg:A:q:1'); expect(b).toBe('msg:B:q:1');
  });
  it('a named operation keeps its own identity but settles with the scope', async () => {
    await withOpScope('msg:A', async () => expect(namedOpRef('batch:9:tx')).toEqual({ op: 'batch:9:tx', scope: 'msg:A' }));
  });
  it('knows when it is on the last attempt', async () => {
    expect(onFinalAttempt()).toBe(false);
    await withOpScope('m', async () => expect(onFinalAttempt()).toBe(false));
    await withOpScope('m', async () => expect(onFinalAttempt()).toBe(true), { final: () => true });
  });
});

describe('send at most once (sendOnce)', () => {
  it('sends the first time and skips every later attempt', async () => {
    const key = `t:${rnd()}`; let n = 0;
    const a = await sendOnce(key, async () => ++n); const b = await sendOnce(key, async () => ++n);
    expect(a).toEqual({ sent: true, value: 1 }); expect(b).toEqual({ sent: false }); expect(n).toBe(1);
  });
  it('20 concurrent attempts (two workers, a retry, a re-run): exactly one send', async () => {
    const key = `t:${rnd()}`; let n = 0;
    await Promise.all(Array.from({ length: 20 }, () => sendOnce(key, async () => { n += 1; await new Promise((r) => setTimeout(r, 30)); })));
    expect(n).toBe(1);
  });
  it('a send that FAILS releases the key, so the retry can still deliver it', async () => {
    const key = `t:${rnd()}`; let n = 0;
    await expect(sendOnce(key, async () => { n += 1; throw new Error('WhatsApp 500'); })).rejects.toThrow();
    const again = await sendOnce(key, async () => { n += 1; return 'ok'; });
    expect(again).toEqual({ sent: true, value: 'ok' }); expect(n).toBe(2);
  });
  it('a process that died MID-send does not lose the notification: after the short "sending" window the re-run sends it', async () => {
    const key = `t:${rnd()}`;
    await __sendOnceRedis().set(`sent:${key}`, 'sending', 'EX', 60);                // what a killed process leaves behind
    expect(await sendOnce(key, async () => 'x')).toEqual({ sent: false });           // still inside the window: not sent twice at once
    await __sendOnceRedis().expire(`sent:${key}`, 1); await new Promise((r) => setTimeout(r, 1200));
    expect(await sendOnce(key, async () => 'x')).toEqual({ sent: true, value: 'x' });
  });
});

describe('per-operation counters (a retry never counts twice)', () => {
  it('dailyCount with an operation id counts each operation once, and a give-back is exact', async () => {
    const key = `d:${rnd()}`;
    expect((await dailyCount(redis, key, 3, 'op1')).n).toBe(1);
    expect((await dailyCount(redis, key, 3, 'op1')).n).toBe(1);        // the retry
    expect((await dailyCount(redis, key, 3, 'op2')).n).toBe(2);
    expect((await dailyCount(redis, key, 3, 'op3')).ok).toBe(true);
    expect((await dailyCount(redis, key, 3, 'op4')).ok).toBe(false);   // the cap still works
    await uncountOnce(redis, key, 'op2'); await uncountOnce(redis, key, 'op2');
    expect((await dailyCount(redis, key, 3, 'op5')).n).toBe(4);        // op2 was given back ONCE (op1, op3, op4, op5 remain; a refused attempt counts, exactly as the old counter did)
  });
  it('without an operation id it behaves exactly as before (a plain counter)', async () => {
    const key = `d:${rnd()}`; expect((await dailyCount(redis, key, 2)).n).toBe(1); expect((await dailyCount(redis, key, 2)).n).toBe(2);
  });
  it('videos today: counting the same video twice, or giving it back twice, changes nothing', async () => {
    const biz = `b-${rnd()}`;
    await countVideoToday(biz, 'v1'); await countVideoToday(biz, 'v1'); await countVideoToday(biz, 'v2');
    expect(await videosToday(biz)).toBe(2);
    await uncountVideoToday(biz, 'v1'); await uncountVideoToday(biz, 'v1');
    expect(await videosToday(biz)).toBe(1);
  });
});
