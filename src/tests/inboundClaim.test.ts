/**
 * S1: an inbound message must never be lost because a job crashed between "database claim inserted" and "claimed saved on the job".
 *
 * MOCK-BASED. The real `processInbound` and the real `claimMessageId` run; the database, Redis and BullMQ are in-memory fakes, and a "job" is
 * a small object whose `updateData` behaves like BullMQ's (it sets `job.data` first, then writes to Redis, so a failed write leaves the local
 * copy ahead of what is stored). A retry is modelled by building a NEW job from what was actually persisted, exactly as BullMQ re-reads it.
 * The persistence itself (real Redis + real BullMQ retries and stalled-job recovery) is proven in inboundRecovery.redis.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379',
  });
});

const h = vi.hoisted(() => {
  const now = new Date().toISOString();
  // An existing owner, so a plain "Hi" takes the ordinary path (greeting reply) instead of creating a business.
  const OWNER_ROW = {
    id: 'u1', business_id: 'b1', phone_number: '2348011112222', full_name: 'Ada', role: 'owner', is_active: true,
    businesses: { id: 'b1', name: 'Ada Fabrics', owner_phone: '2348011112222', subscription_tier: 'starter_5k', created_at: now, trial_ends_at: now, subscription_expires_at: now, logo_url: 'none' },
  };
  const state = {
    claimed: new Set<string>(),            // rows of processed_messages
    owners: new Map<string, string | null>(), // claimed_by of each row (null = made before migration 024)
    columnMissing: false,                  // simulate "migration 024 not applied"
    ownerInserts: 0,                       // how many inserts carried a token
    claimInserts: 0,                       // how many inserts were ATTEMPTED
    sent: [] as { to: string; body: string }[],
    redis: new Map<string, unknown>(),
  };
  const chain = (table: string, op = 'select', payload?: Record<string, unknown>, eq: Record<string, unknown> = {}): any => new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') {
        return (res: any, rej: any) => {
          if (table === 'processed_messages' && op === 'insert') {
            state.claimInserts += 1;
            const id = String(payload?.wa_message_id);
            if (payload && 'claimed_by' in payload) {
              if (state.columnMissing) return Promise.resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'claimed_by' column of 'processed_messages'" } }).then(res, rej);
              state.ownerInserts += 1;
            }
            if (state.claimed.has(id)) return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }).then(res, rej);
            state.claimed.add(id); state.owners.set(id, (payload?.claimed_by as string | undefined) ?? null);
          }
          return Promise.resolve({ data: [], error: null }).then(res, rej);
        };
      }
      if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve({
        data: table === 'business_users' ? OWNER_ROW : table === 'processed_messages' && state.owners.has(String(eq.wa_message_id)) ? { claimed_by: state.owners.get(String(eq.wa_message_id)) } : null, error: null });
      if (prop === 'eq') return (c: string, v: unknown) => chain(table, op, payload, { ...eq, [c]: v });
      if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return (a: Record<string, unknown>) => chain(table, prop, a, eq);
      return () => chain(table, op, payload, eq);
    },
  });
  const client = { from: (t: string) => chain(t), rpc: () => Promise.resolve({ data: null, error: null }), storage: { from: () => ({}) } };
  class FakeRedis {
    on() { return this; }
    async get(k: string) { return (state.redis.get(k) as string | undefined) ?? null; }
    async set(k: string, v: unknown, ...a: unknown[]) { if (a.includes('NX') && state.redis.has(k)) return null; state.redis.set(k, String(v)); return 'OK'; }
    async del(...ks: string[]) { ks.forEach((k) => state.redis.delete(k)); return ks.length; }
    async incr(k: string) { const n = Number(state.redis.get(k) ?? 0) + 1; state.redis.set(k, n); return n; }
    async exists(k: string) { return state.redis.has(k) ? 1 : 0; }
    async getdel(k: string) { const v = state.redis.get(k) ?? null; state.redis.delete(k); return v; }
    async expire() { return 1; } async pexpire() { return 1; }
    multi() { const m: any = { rpush: () => m, pexpire: () => m, lrange: () => m, del: () => m, exec: async () => [] }; return m; }
  }
  return { state, client, FakeRedis };
});

vi.mock('@supabase/supabase-js', () => ({ createClient: () => h.client }));
vi.mock('ioredis', () => ({ Redis: h.FakeRedis }));
vi.mock('bullmq', () => ({
  Queue: class { add = vi.fn(async () => undefined); getJobCounts = vi.fn(async () => ({})); getJob = vi.fn(async () => undefined); upsertJobScheduler = vi.fn(); },
  Worker: class { on() { return this; } close() { return Promise.resolve(); } },
  DelayedError: class DelayedError extends Error {},
}));

import { DelayedError } from 'bullmq';
import { __resetOwnerColumnProbe } from '../db/supabase.js';
import { processInbound, type InboundJobData } from '../workers/messageWorker.js';

const PHONE = '2348011112222';
const MSG = (id: string): InboundJobData['msg'] => ({ id, from: PHONE, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hi' } }) as never;

/** A job that behaves like BullMQ's for the parts that matter here. `persisted` is what Redis really holds. */
function makeJob(persisted: { current: InboundJobData }, failUpdate?: (d: InboundJobData) => boolean, log?: string[]) {
  const job: any = {
    id: 'wa-job', opts: { attempts: 3 }, attemptsMade: 0,
    data: structuredClone(persisted.current),
    async updateData(d: InboundJobData) {
      job.data = d;                                                         // BullMQ sets the local copy first…
      if (failUpdate?.(d)) throw new Error('redis write failed');           // …so a failed write leaves it ahead of Redis
      persisted.current = structuredClone(d);
      log?.push(d.claimed ? 'save:claimed' : 'save:claiming');
    },
    moveToDelayed: vi.fn(async () => undefined),
  };
  return job;
}
const fresh = (id: string): { current: InboundJobData } => ({ current: { msg: MSG(id), profileName: null } });
const messagesSent = () => h.state.sent.filter((s) => !s.body.includes('"status":"read"'));

beforeEach(() => {
  h.state.claimed.clear(); h.state.owners.clear(); h.state.columnMissing = false; h.state.ownerInserts = 0; __resetOwnerColumnProbe(); h.state.claimInserts = 0; h.state.sent.length = 0; h.state.redis.clear();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
    const body = String(init?.body ?? '');
    h.state.sent.push({ to: (JSON.parse(body || '{}') as { to?: string }).to ?? '', body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out' }] }) } as never;
  }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('S1: inbound claim recovery', () => {
  it('1. a normal first delivery claims once and is processed once', async () => {
    const stored = fresh('wamid.A');
    await processInbound(makeJob(stored));
    expect(h.state.claimInserts).toBe(1);
    expect(h.state.claimed.has('wamid.A')).toBe(true);
    expect(messagesSent().length).toBe(1);                                   // exactly one reply
    expect(stored.current).toMatchObject({ claiming: true, claimed: true });
  });

  it('the marker is saved BEFORE the database claim, and "claimed" after it', async () => {
    const order: string[] = [];
    const stored = fresh('wamid.ORDER');
    const origInsert = h.client.from;
    h.client.from = ((t: string) => { if (t === 'processed_messages') order.push('db:claim'); return origInsert(t); }) as never;
    try { await processInbound(makeJob(stored, undefined, order)); } finally { h.client.from = origInsert; }
    expect(order.filter((o) => o === 'save:claiming' || o === 'db:claim' || o === 'save:claimed')).toEqual(['save:claiming', 'db:claim', 'save:claimed']);
  });

  it('2. a genuine duplicate (another job already claimed it, no marker on this one) is rejected', async () => {
    await processInbound(makeJob(fresh('wamid.DUP')));                       // the original delivery
    expect(messagesSent().length).toBe(1);

    const duplicate = fresh('wamid.DUP');                                    // Meta delivered it again: a DIFFERENT job, no marker
    await processInbound(makeJob(duplicate));
    expect(messagesSent().length).toBe(1);                                   // still one reply: the duplicate did nothing
    expect(duplicate.current.claimed).toBeUndefined();
  });

  it('an attempt count never vouches for a job: a duplicate that waited for the lock is still a duplicate', async () => {
    await processInbound(makeJob(fresh('wamid.WAIT')));
    const dup = makeJob(fresh('wamid.WAIT'));
    dup.attemptsMade = 2;                                                    // retried / delayed several times, but never wrote a marker of its own
    await processInbound(dup);
    expect(messagesSent().length).toBe(1);
  });

  it('3. a retry whose own marker is saved, with the database claim already present, continues processing', async () => {
    h.state.claimed.add('wamid.RETRY');                                      // the earlier run inserted the row…
    const stored = { current: { msg: MSG('wamid.RETRY'), profileName: null, claiming: true } as InboundJobData }; // …and had saved its marker
    await processInbound(makeJob(stored));
    expect(messagesSent().length).toBe(1);
    expect(stored.current).toMatchObject({ claiming: true, claimed: true });
  });

  it('4. if saving the marker fails, NO database claim is made, and the retry then works normally', async () => {
    const stored = fresh('wamid.NOSAVE');
    await expect(processInbound(makeJob(stored, () => true))).rejects.toThrow('redis write failed');
    expect(h.state.claimInserts).toBe(0);                                    // nothing was claimed
    expect(h.state.claimed.size).toBe(0);
    expect(stored.current.claiming).toBeUndefined();                         // and nothing was persisted
    expect(messagesSent().length).toBe(0);

    await processInbound(makeJob(stored));                                   // the queue's retry
    expect(h.state.claimed.has('wamid.NOSAVE')).toBe(true);
    expect(messagesSent().length).toBe(1);
  });

  it('5. a crash after the database claim but before "claimed" is saved recovers (this was the lost-message case)', async () => {
    const stored = fresh('wamid.CRASH');
    // First run: marker saved, row inserted, then the write of `claimed` fails (the process could equally have died right here).
    await expect(processInbound(makeJob(stored, (d) => d.claimed === true))).rejects.toThrow('redis write failed');
    expect(h.state.claimed.has('wamid.CRASH')).toBe(true);                   // the row exists
    expect(stored.current).toMatchObject({ claiming: true });               // the marker survived
    expect(stored.current.claimed).toBeUndefined();
    expect(messagesSent().length).toBe(0);                                   // nothing was processed yet

    await processInbound(makeJob(stored));                                   // retry: claim says "taken", but the marker proves it is ours
    expect(messagesSent().length).toBe(1);                                   // processed, not dropped
    expect(stored.current).toMatchObject({ claiming: true, claimed: true });
  });

  it('a crash after the marker but BEFORE the database insert also recovers (the claim then simply succeeds)', async () => {
    const stored = { current: { msg: MSG('wamid.EARLY'), profileName: null, claiming: true } as InboundJobData };   // marker saved, no row
    await processInbound(makeJob(stored));
    expect(h.state.claimed.has('wamid.EARLY')).toBe(true);
    expect(messagesSent().length).toBe(1);
  });

  it('a database error during the claim leaves a marker, and the retry recovers whether or not the row was committed', async () => {
    const stored = fresh('wamid.DBERR');
    const origFrom = h.client.from;
    // The row IS committed, but the client reports an error (a timeout after commit): the worst ambiguity.
    h.client.from = ((t: string) => {
      if (t === 'processed_messages') { h.state.claimed.add('wamid.DBERR'); return { insert: () => Promise.resolve({ error: { code: '08006', message: 'connection lost' } }) } as never; }
      return origFrom(t);
    }) as never;
    try { await expect(processInbound(makeJob(stored))).rejects.toThrow('connection lost'); } finally { h.client.from = origFrom; }
    expect(stored.current.claiming).toBe(true);
    await processInbound(makeJob(stored));
    expect(messagesSent().length).toBe(1);
  });

  it('6. a completed job never processes the same message twice, even if the same delivery arrives again', async () => {
    const stored = fresh('wamid.DONE');
    await processInbound(makeJob(stored));
    expect(messagesSent().length).toBe(1);
    await processInbound(makeJob(fresh('wamid.DONE')));                      // redelivered after completion
    await processInbound(makeJob(fresh('wamid.DONE')));
    expect(messagesSent().length).toBe(1);
  });

  it('a retry of a job that already saved "claimed" skips the database claim entirely', async () => {
    const stored = { current: { msg: MSG('wamid.SKIP'), profileName: null, claiming: true, claimed: true } as InboundJobData };
    await processInbound(makeJob(stored));
    expect(h.state.claimInserts).toBe(0);
    expect(messagesSent().length).toBe(1);
  });

  it('the per-phone lock still comes first: a busy phone delays the job and touches neither the marker nor the database', async () => {
    h.state.redis.set(`lock:msg:${PHONE}`, 'other-job');
    const stored = fresh('wamid.LOCKED');
    const job = makeJob(stored);
    await expect(processInbound(job, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalled();
    expect(h.state.claimInserts).toBe(0);
    expect(stored.current.claiming).toBeUndefined();
    expect(h.state.redis.get(`lock:msg:${PHONE}`)).toBe('other-job');        // the other job's lock is not ours to release
  });
});

// ═════════════════════════ migration 024: the database row names its owner ═════════════════════════
describe('S1 ownership (claimed_by, migration 024)', () => {
  const tok = (id: string, token: string): { current: InboundJobData } => ({ current: { msg: MSG(id), profileName: null, claimToken: token } });
  const replies = () => messagesSent().length;

  it('the first delivery stores its own token with the row', async () => {
    await processInbound(makeJob(tok('wamid.O1', 'T1')));
    expect(h.state.owners.get('wamid.O1')).toBe('T1'); expect(replies()).toBe(1);
  });
  it('a genuine duplicate (different token) is dropped', async () => {
    await processInbound(makeJob(tok('wamid.O2', 'T1')));
    await processInbound(makeJob(tok('wamid.O2', 'T2')));
    expect(replies()).toBe(1);
  });
  it('a duplicate that crashed after saving its marker is STILL dropped on retry (the residual hole of the marker design)', async () => {
    await processInbound(makeJob(tok('wamid.O3', 'T1')));                    // the original delivery
    const dup = tok('wamid.O3', 'T2');
    // The duplicate saves `claiming`, then dies before it learns the claim result: its stored data has the marker but no `claimed`.
    dup.current = { ...dup.current, claiming: true };
    await processInbound(makeJob(dup));                                      // its retry
    expect(replies()).toBe(1);                                               // the marker alone no longer lets it through: its token is not the row's owner
  });
  it('a retry whose OWN token owns the row continues even if its marker was never saved', async () => {
    h.state.claimed.add('wamid.O4'); h.state.owners.set('wamid.O4', 'T1');
    await processInbound(makeJob(tok('wamid.O4', 'T1')));
    expect(replies()).toBe(1);
  });
  it('a row from before the migration (no owner): the marker still decides, exactly as before', async () => {
    h.state.claimed.add('wamid.O5'); h.state.owners.set('wamid.O5', null);
    await processInbound(makeJob(tok('wamid.O5', 'T1')));                    // no marker → duplicate
    expect(replies()).toBe(0);
    const own = { current: { msg: MSG('wamid.O6'), profileName: null, claimToken: 'T1', claiming: true } as InboundJobData };
    h.state.claimed.add('wamid.O6'); h.state.owners.set('wamid.O6', null);
    await processInbound(makeJob(own));                                      // marker saved by an earlier run → ours
    expect(replies()).toBe(1);
  });
  it('migration not applied yet: falls back to the older claim and remembers it (no repeated failing inserts)', async () => {
    h.state.columnMissing = true;
    await processInbound(makeJob(tok('wamid.O7', 'T1')));
    expect(replies()).toBe(1); expect(h.state.claimed.has('wamid.O7')).toBe(true);
    const before = h.state.claimInserts;
    await processInbound(makeJob(tok('wamid.O8', 'T1')));
    expect(h.state.claimInserts - before).toBe(1);                           // one insert, not a failed token insert plus a retry
    expect(h.state.ownerInserts).toBe(0);
  });
  it('a job queued before the deploy (no token) behaves exactly like the older version', async () => {
    await processInbound(makeJob(fresh('wamid.O9'))); await processInbound(makeJob(fresh('wamid.O9')));
    expect(replies()).toBe(1);
  });
  it('the marker is still saved BEFORE the database claim', async () => {
    const order: string[] = []; const stored = tok('wamid.O10', 'T1');
    const origFrom = h.client.from;
    h.client.from = ((t: string) => { if (t === 'processed_messages') order.push('db:claim'); return origFrom(t); }) as never;
    try { await processInbound(makeJob(stored, undefined, order)); } finally { h.client.from = origFrom; }
    expect(order.filter((o) => o === 'save:claiming' || o === 'db:claim' || o === 'save:claimed')).toEqual(['save:claiming', 'db:claim', 'save:claimed']);
  });
});

describe('delivery identity', () => {
  it('every delivery gets its own claim token, and carries the message untouched', async () => {
    const { deliveryJob } = await import('../lib/delivery.js');
    const a = deliveryJob(MSG('wamid.D'), 'Ada'), b = deliveryJob(MSG('wamid.D'), 'Ada');
    expect(a.claimToken).toMatch(/^[0-9a-f-]{36}$/); expect(a.claimToken).not.toBe(b.claimToken);
    expect(a.msg.id).toBe('wamid.D'); expect(a.profileName).toBe('Ada');
  });
});
