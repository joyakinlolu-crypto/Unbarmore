/**
 * First-win guide (2 Jan 2027).
 *
 * Why: the first ad sign-ups talked to the bot (one sent 11 messages) but none saved an entry. The bot answered each message and stopped; nothing
 * brought them back to the one step that makes Unbarmore click. For a NEW shop (first 48 hours) with NO saved entry yet, a reply that has no other
 * question or buttons of its own ends with ONE next step: send one sale, with an example written for their kind of business.
 *
 * Gentle on purpose: never on two replies in a row, never more than MAX_NUDGES in total, never when the reply already shows an example, never for staff,
 * and it stops for good the moment the shop has one confirmed entry. It never sends a message of its own: it only adds a line to a reply being sent.
 */
import { z } from 'zod';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { db } from '../db/supabase.js';
import { generateStructured } from '../services/geminiBrain.js';

export const GUIDE_WINDOW_MS = 48 * 3_600_000;
export const MAX_NUDGES = 5;

let client: Redis | null = null;
const redis = () => (client ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, commandTimeout: 4000 }));

const KEY = (phone: string) => `fwg:n:${phone}`;          // replies counted since the guide started (a nudge goes on every other one)
const SENT = (phone: string) => `fwg:sent:${phone}`;      // nudges sent so far
const LAST = (phone: string) => `fwg:last:${phone}`;      // the reply number that carried the last nudge
const EX = (businessId: string) => `fwg:ex:${businessId}`; // the example written for this shop (one AI call per shop)

/** Generic examples by kind of business: used until (or instead of) the AI's own. Real log format the bot understands. */
export function fallbackExample(kind: string | null | undefined): string {
  if (kind === 'services') return 'did braids for Ada 15k transfer';
  return 'sold 2 bags rice 30k cash';
}

/** The AI's example must read like a real entry: short, an amount in naira shorthand, no quotes or extra chatter. Anything else falls back. */
export function cleanExample(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.replace(/["“”_*]/g, '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  if (t.length < 8 || t.length > 60) return null;
  if (!/\d/.test(t)) return null;                                   // an entry always has an amount
  if (!/^(?:sold|did|fixed|made|delivered|collected|bought|paid)\b/i.test(t)) return null;
  return t.charAt(0).toLowerCase() + t.slice(1);
}

const ExampleSchema = z.object({ example: z.string() });
type ExampleMaker = (hint: string) => Promise<string | null>;
let makeExample: ExampleMaker = async (hint) => {
  if (env.NODE_ENV === 'test') return null;   // tests never reach the network; they use setExampleMaker
  const r = await generateStructured({
    schema: ExampleSchema, kind: 'message', temperature: 0.4,
    system: 'You write ONE example message a Nigerian small-business owner would send to record a sale. Match their business. Under 9 words, lowercase, start with "sold" (or "did" for a service), one amount with k for thousands, end with cash or transfer. Example: sold 2 crates of eggs 9k cash',
    parts: [{ text: `Their business: ${hint.slice(0, 200)}` }],
  });
  return r.example;
};
/** Tests only. */
export const setExampleMaker = (f: ExampleMaker): void => { makeExample = f; };

export interface GuideShop { id: string; created_at: string; about_business?: string | null; business_kind?: string | null; name?: string | null }

/** Pure: should this reply carry the nudge? */
export function guideDue(o: { ageMs: number; hasEntry: boolean; isStaff: boolean; replyHasButtons: boolean; replyShowsExample: boolean; sessionIdle: boolean; replyNo: number; lastNudgeNo: number | null; sent: number }): boolean {
  if (o.isStaff || o.hasEntry || o.ageMs > GUIDE_WINDOW_MS) return false;
  if (o.replyHasButtons || o.replyShowsExample || !o.sessionIdle) return false;
  if (o.sent >= MAX_NUDGES) return false;
  return o.lastNudgeNo === null || o.replyNo - o.lastNudgeNo >= 2;   // never on two replies in a row
}

/** The reply already tells them what to send ("sold 2 bags rice…", "Tell me your last sale"): no second example on top. */
export const showsExample = (replyText: string): boolean => /\b(?:sold|did braids)\s+\d|tell me your last sale|send one sale|send (?:me )?your last sale/i.test(replyText);

export const guideLines = (example: string): string[] => ['', `👉 *Your next step:* send me one sale, like _${example}_. I'll record it and show you today's money.`];

/**
 * Called from the reply loop for an owner's reply. Returns the lines to add, or null. Never throws: a guide is never worth breaking a reply.
 * `inboundText` is what they just wrote: it tells the AI their kind of business when the shop has not said yet.
 */
export async function firstWinGuide(o: { phone: string; shop: GuideShop; isStaff: boolean; replyText: string; replyHasButtons: boolean; sessionIdle: boolean; inboundText: string; now?: number }): Promise<string[] | null> {
  try {
    const now = o.now ?? Date.now();
    const ageMs = now - Date.parse(o.shop.created_at);
    if (o.isStaff || ageMs > GUIDE_WINDOW_MS) return null;
    const { data } = await db.from('transactions').select('id').eq('business_id', o.shop.id).eq('status', 'confirmed').limit(1);
    const hasEntry = (data ?? []).length > 0;
    if (hasEntry) return null;
    const r = redis();
    const replyNo = await r.incr(KEY(o.phone));
    await r.expire(KEY(o.phone), 3 * 86_400);
    const sent = Number((await r.get(SENT(o.phone))) ?? 0);
    const lastRaw = await r.get(LAST(o.phone));
    if (!guideDue({ ageMs, hasEntry, isStaff: o.isStaff, replyHasButtons: o.replyHasButtons, replyShowsExample: showsExample(o.replyText), sessionIdle: o.sessionIdle, replyNo, lastNudgeNo: lastRaw === null ? null : Number(lastRaw), sent })) return null;
    let example = await r.get(EX(o.shop.id));
    if (!example) {
      const hint = [o.shop.about_business, o.inboundText.split(/\s+/).length >= 2 ? o.inboundText : null, o.shop.name && !/^my business$/i.test(o.shop.name) ? o.shop.name : null].filter(Boolean).join(' · ');
      const ai = hint ? cleanExample(await makeExample(hint).catch(() => null)) : null;
      example = ai ?? fallbackExample(o.shop.business_kind);
      if (ai) await r.set(EX(o.shop.id), example, 'EX', 3 * 86_400);   // keep a good one; a fallback is retried when they say more
    }
    await r.incr(SENT(o.phone)); await r.expire(SENT(o.phone), 3 * 86_400);
    await r.set(LAST(o.phone), String(replyNo), 'EX', 3 * 86_400);
    return guideLines(example);
  } catch (e) {
    console.error('[first-win-guide]', String((e as Error)?.message ?? e).slice(0, 160));
    return null;
  }
}
