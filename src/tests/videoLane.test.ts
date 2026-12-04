import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379',
  });
});
import { aheadOfMe, LANE, summarize, videoPriority } from '../lib/videoLane.js';

describe('who goes first in the video line', () => {
  it('paid plans and bought credits beat free trials; a remake goes one step ahead within its group', () => {
    expect(videoPriority({ tier: 'starter_5k' })).toBe(LANE.paid);
    expect(videoPriority({ tier: 'growth_15k' })).toBe(LANE.paid);
    expect(videoPriority({ tier: 'trial', creditFunded: true })).toBe(LANE.paid);
    expect(videoPriority({ tier: 'trial' })).toBe(LANE.free);
    expect(videoPriority({ tier: 'free_limited' })).toBe(LANE.free);
    expect(videoPriority({ tier: 'starter_5k', redo: true })).toBe(LANE.paidRedo);
    expect(videoPriority({ tier: 'trial', redo: true })).toBe(LANE.freeRedo);
    expect(LANE.paidRedo).toBeLessThan(LANE.paid);
    expect(LANE.paid).toBeLessThan(LANE.freeRedo);
  });
});

describe('how many are really ahead of me', () => {
  const q = (jobs: { id: string; p: number }[]) => ({ getJobs: async () => jobs.map((j) => ({ id: j.id, opts: { priority: j.p } })) }) as never;
  const line = [{ id: 'a', p: LANE.paid }, { id: 'b', p: LANE.free }, { id: 'c', p: LANE.free }, { id: 'me', p: LANE.free }];
  it('a paying customer only waits behind paying customers', async () => {
    expect(await aheadOfMe(q([...line, { id: 'new', p: LANE.paid }]), LANE.paid, 'new')).toBe(1);
  });
  it('a free user waits behind everyone in the same or a better lane, but not behind itself', async () => {
    expect(await aheadOfMe(q(line), LANE.free, 'me')).toBe(3);
  });
  it('a broken queue never blocks the reply', async () => {
    expect(await aheadOfMe({ getJobs: async () => { throw new Error('redis'); } } as never, LANE.free)).toBe(0);
  });
});

describe('render time summary', () => {
  it('is null with nothing recorded', () => expect(summarize([])).toBeNull());
  it('gives average, 9-in-10 and longest', () => {
    expect(summarize([60, 120, 180, 240, 300, 360, 420, 480, 540, 600])).toEqual({ n: 10, avg: 330, p90: 600, max: 600 });
  });
});
