import crypto from 'node:crypto';
import { LAST_STEP } from './types.js';
import { db } from '../db/supabase.js';
import type { Lead, LeadStatus, NewLead } from './types.js';

/**
 * ALL database access of the outreach engine, behind one interface. The logic modules (ingest, drop, commands) only know this interface, so they are tested
 * with an in-memory copy; this file is the only place that knows the table names. Nothing in the product reads these tables.
 */
export interface Funnel { autoBots?: number; queued: number; active: number; sent: number; opened: number; replied: number; converted: number; optedOut: number; noWhatsapp: number; completed: number; total: number }

/** A lead that became a shop, and when that shop first confirmed an entry (null = never yet). */
export interface ConvertedLead { name: string; phone: string; convertedAt: string; firstEntryAt: string | null }

export interface SearchStat { query: string; leads: number; sent: number; replied: number; converted: number }

export interface OutreachRepo {
  knownPhones(phones: string[]): Promise<Set<string>>;
  insertLeads(rows: NewLead[]): Promise<number>;
  monthSpendUsd(sinceIso: string): Promise<number>;
  lastRunByQuery(): Promise<Map<string, string>>;
  searchRunning(sinceIso: string): Promise<boolean>;
  searchStats(queries: string[]): Promise<SearchStat[]>;
  startRun(query: string): Promise<string | null>;
  finishRun(id: string, patch: { status: string; items_found: number; leads_added: number; usd: number; apify_run_id: string | null }): Promise<void>;
  releaseOldDrops(today: string): Promise<void>;
  todaysDrop(today: string): Promise<Lead[]>;
  freshQueue(limit: number): Promise<Lead[]>;
  dueFollowups(nowIso: string, limit: number): Promise<Lead[]>;
  dueReplyNudges(nowIso: string, limit: number): Promise<Lead[]>;
  clearNudge(ids: string[]): Promise<number>;
  assignDrop(items: { id: string; step: number; no: number }[], today: string): Promise<void>;
  latestDropDay(): Promise<string | null>;
  byCode(code: string): Promise<Lead | null>;
  byCodeAny(code: string): Promise<Lead | null>;
  messagedLeads(): Promise<Lead[]>;
  byDropNo(day: string, no: number): Promise<Lead | null>;
  markOpened(id: string, nowIso: string): Promise<void>;
  markSent(ids: string[], step: number, nowIso: string, nextFollowupIso: string | null): Promise<number>;
  openedNotMarked(today: string): Promise<Lead[]>;
  ensureSent(ids: string[], nowIso: string): Promise<number>;
  restoreUnsent(lead: Lead, nowIso: string): Promise<void>;
  setStatus(ids: string[], status: LeadStatus, patch?: Record<string, unknown>): Promise<number>;
  funnel(): Promise<Funnel>;
  shopCount(): Promise<number>;
  convertByPhone(phone: string, businessId: string, userId: string | null): Promise<number>;
  convertByCode(code: string, businessId: string, userId: string | null): Promise<number>;
  convertedWithFirstEntry(): Promise<ConvertedLead[]>;
  purge(cutoffIso: string): Promise<number>;
  /** Which pain(s) the lead picked (migration 056). Best effort: never throws. */
  setPain?(id: string, pains: string[], nowIso: string): Promise<void>;
  /** Every lead with a saved pain, for PAINS. */
  painRows?(): Promise<{ pain_picked: string; search_query: string | null; category: string | null }[]>;
}

const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
/** 8 characters from letters and digits that cannot be mistaken for each other (no 0, 1, i, l, o): about 8.5 × 10¹¹ possibilities, so a link cannot be guessed. */
export const newCode = (): string => Array.from({ length: 8 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('').replace(/[^a-z2-9]/g, 'x');
const chunk = <T,>(a: T[], n = 200): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_v, i) => a.slice(i * n, (i + 1) * n));

/** Campaigns other than the original one. Unbarmore's own view is "everything that is not another campaign", so its rows (all of them 'unbarmore') are never mixed with theirs. */
export const OTHER_CAMPAIGNS = ['acenook'] as const;
/** Campaign filters only exist once a second campaign is switched on (which needs migration 044). Until then the engine runs exactly as it always did. */
export const campaignsScoped = (e: Record<string, string | undefined> = process.env): boolean => (e.ACENOOK_OUTREACH_ENABLED ?? '').toLowerCase() === 'true';

/** `campaign` is the brand this repo works for: every list, count, drop and spend figure it returns is that campaign's only. `opts.scoped` is for tests. */
export function supabaseRepo(campaign: string = 'unbarmore', opts: { scoped?: boolean } = {}): OutreachRepo {
  const scoped = opts.scoped ?? campaignsScoped();
  const scope = (q: any): any => (!scoped ? q : campaign === 'unbarmore' ? OTHER_CAMPAIGNS.reduce((qq, c) => qq.neq('campaign', c), q) : q.eq('campaign', campaign));
  const leads = () => db.from('outreach_leads');
  const sel = (cols: string, o?: any): any => scope(leads().select(cols, o));
  const runsSel = (cols: string): any => scope(db.from('outreach_runs').select(cols));
  const count = async (f: (q: any) => any): Promise<number> => { const r = await f(sel('id', { count: 'exact', head: true })); return r.count ?? 0; };
  return {
    async knownPhones(phones) {
      const out = new Set<string>();
      for (const part of chunk(phones)) {
        const [b, u, s, l] = await Promise.all([
          db.from('businesses').select('owner_phone').in('owner_phone', part),
          db.from('business_users').select('phone_number').in('phone_number', part),
          db.from('whatsapp_sessions').select('phone_number').in('phone_number', part),
          leads().select('phone_e164').in('phone_e164', part),
        ]);
        for (const r of (b.data ?? []) as { owner_phone: string }[]) out.add(r.owner_phone);
        for (const r of (u.data ?? []) as { phone_number: string }[]) out.add(r.phone_number);
        for (const r of (s.data ?? []) as { phone_number: string }[]) out.add(r.phone_number);
        for (const r of (l.data ?? []) as { phone_e164: string }[]) out.add(r.phone_e164);
      }
      return out;
    },
    async insertLeads(rowsIn) {
      const rows = scoped ? rowsIn.map((r) => ({ campaign, segment: null, ...r })) : rowsIn;      // each new lead is stamped with the brand that found it
      let added = 0;
      for (let part of chunk(rows, 100)) {
        let bulk = await leads().upsert(part, { onConflict: 'phone_e164', ignoreDuplicates: true }).select('id');
        if (bulk.error && /search_query/i.test(String((bulk.error as { message?: string }).message))) {      // migration 043 not run yet: save the leads without the search name rather than lose them
          part = part.map(({ search_query: _q, ...rest }) => rest);
          bulk = await leads().upsert(part, { onConflict: 'phone_e164', ignoreDuplicates: true }).select('id');
        }
        if (!bulk.error) { added += bulk.data?.length ?? 0; continue; }
        for (const r of part) {                                                        // a code or a place id clashed: one at a time, a fresh code each retry
          for (let t = 0; t < 3; t++) {
            const one = await leads().insert(t ? { ...r, code: newCode() } : r).select('id');
            if (!one.error) { added++; break; }
            if ((one.error as { code?: string }).code !== '23505') break;
            const dup = await leads().select('id').eq('phone_e164', r.phone_e164).maybeSingle();
            if (dup.data) break;                                                       // the phone is already there: nothing to add
          }
        }
      }
      return added;
    },
    async monthSpendUsd(since) { const { data } = await runsSel('usd').gte('started_at', since).limit(1000); return ((data ?? []) as { usd: number }[]).reduce((a, r) => a + Number(r.usd ?? 0), 0); },
    async lastRunByQuery() {
      const { data } = await runsSel('query, started_at, status').order('started_at', { ascending: false }).limit(500);
      const m = new Map<string, string>();
      for (const r of (data ?? []) as { query: string; started_at: string; status: string }[]) if (!/^ERROR|^started$/.test(r.status) && !m.has(r.query)) m.set(r.query, r.started_at);     // a search that failed to start can be tried again
      return m;
    },
    async searchRunning(sinceIso) { const { data } = await runsSel('id').eq('status', 'started').gte('started_at', sinceIso).limit(1); return (data ?? []).length > 0; },
    async searchStats(queries) {
      const out: SearchStat[] = [];
      for (const query of queries) {
        const [l, s, r, c] = await Promise.all([count((q) => q.eq('search_query', query)), count((q) => q.eq('search_query', query).gte('sequence_step', 1)), count((q) => q.eq('search_query', query).eq('status', 'replied')), count((q) => q.eq('search_query', query).eq('status', 'converted'))]);
        out.push({ query, leads: l, sent: s, replied: r, converted: c });
      }
      return out;
    },
    async startRun(query) { const r = await db.from('outreach_runs').insert(scoped ? { query, campaign } : { query }).select('id'); return ((r.data ?? [])[0] as { id: string } | undefined)?.id ?? null; },
    async finishRun(id, p) { await db.from('outreach_runs').update({ ...p, finished_at: new Date().toISOString() }).eq('id', id); },
    async releaseOldDrops(today) { await scope(leads().update({ dropped_on: null, dropped_step: null, drop_no: null }).lt('dropped_on', today)); },
    async todaysDrop(today) { const { data } = await sel('*').eq('dropped_on', today).order('drop_no', { ascending: true }).limit(200); return (data ?? []) as Lead[]; },
    async freshQueue(limit) { const { data } = await sel('*').eq('status', 'queued').is('dropped_on', null).order('created_at', { ascending: true }).limit(limit); return (data ?? []) as Lead[]; },
    async dueFollowups(nowIso, limit) { const { data } = await sel('*').eq('status', 'active').lt('sequence_step', LAST_STEP).is('dropped_on', null).lte('next_followup_at', nowIso).order('next_followup_at', { ascending: true }).limit(limit); return (data ?? []) as Lead[]; },
    async dueReplyNudges(nowIso, limit) { const { data } = await sel('*').eq('status', 'replied').is('dropped_on', null).not('next_followup_at', 'is', null).lte('next_followup_at', nowIso).order('next_followup_at', { ascending: true }).limit(limit); return (data ?? []) as Lead[]; },
    async clearNudge(ids) {
      if (!ids.length) return 0;
      const r = await leads().update({ next_followup_at: null, updated_at: new Date().toISOString() }).in('id', ids).eq('status', 'replied').select('id');
      return r.data?.length ?? 0;
    },
    async assignDrop(items, today) { for (const i of items) await leads().update({ dropped_on: today, dropped_step: i.step, drop_no: i.no, updated_at: new Date().toISOString() }).eq('id', i.id); },
    async latestDropDay() { const { data } = await sel('dropped_on').not('dropped_on', 'is', null).order('dropped_on', { ascending: false }).limit(1); return ((data ?? [])[0] as { dropped_on: string } | undefined)?.dropped_on ?? null; },
    /** Every lead that was ever dropped or sent: the only ones the founder can have messaged, so the only ones a name can refer to. */
    async messagedLeads() {
      const [sent, dropped] = await Promise.all([sel('*').gte('sequence_step', 1).order('last_contacted_at', { ascending: false }).limit(1000), sel('*').not('dropped_on', 'is', null).limit(500)]);
      const seen = new Set<string>(); const out: Lead[] = [];
      for (const l of [...((sent.data ?? []) as Lead[]), ...((dropped.data ?? []) as Lead[])]) if (!seen.has(l.id)) { seen.add(l.id); out.push(l); }
      return out;
    },
    async byCode(code) { const { data } = await sel('*').eq('code', code).maybeSingle(); return (data as Lead | null) ?? null; },
    /** A lead by code, from ANY campaign: the tap links only know the code, and then look up which brand's messages to use. */
    async byCodeAny(code) { const { data } = await leads().select('*').eq('code', code).maybeSingle(); return (data as Lead | null) ?? null; },
    async byDropNo(day, no) { const { data } = await sel('*').eq('dropped_on', day).eq('drop_no', no).maybeSingle(); return (data as Lead | null) ?? null; },
    async markOpened(id, nowIso) { await leads().update({ last_opened_at: nowIso }).eq('id', id); await leads().update({ opened_at: nowIso }).eq('id', id).is('opened_at', null); },
    async markSent(ids, step, nowIso, next) {
      if (!ids.length) return 0;
      const r = await leads().update({ sequence_step: step, status: step >= LAST_STEP ? 'completed' : 'active', last_contacted_at: nowIso, next_followup_at: next, updated_at: nowIso })
        .in('id', ids).lt('sequence_step', step).in('status', ['queued', 'active']).select('id');
      return r.data?.length ?? 0;
    },
    /** Leads dropped on an EARLIER day that the founder tapped (opened) but never marked as sent: they are about to be released back into the queue. */
    async openedNotMarked(today) { const { data } = await sel('*').not('dropped_on', 'is', null).lt('dropped_on', today).in('status', ['queued', 'active']).not('last_opened_at', 'is', null).limit(300); return (data ?? []) as Lead[]; },
    /** Anyone who answered, ordered or opted out was certainly messaged: make sure they count as sent (step 1 at least). */
    async ensureSent(ids, nowIso) {
      if (!ids.length) return 0;
      const r = await leads().update({ sequence_step: 1, last_contacted_at: nowIso, updated_at: nowIso }).in('id', ids).eq('sequence_step', 0).select('id');
      return r.data?.length ?? 0;
    },
    /** UNSENT: put a lead back one step (never sent at step 1; the follow-up again due now at step 2 or 3), and forget that its link was opened so it is not counted as sent again. */
    async restoreUnsent(lead, nowIso) {
      const back = Math.max(0, lead.sequence_step - 1);
      await leads().update({ sequence_step: back, status: back === 0 ? 'queued' : 'active', last_contacted_at: null, next_followup_at: back === 0 ? null : nowIso, last_opened_at: null, dropped_on: null, dropped_step: null, drop_no: null, updated_at: nowIso }).eq('id', lead.id);
    },
    async setPain(id, pains, nowIso) {
      if (!pains.length) return;
      try { await leads().update({ pain_picked: pains.join(','), pain_at: nowIso }).eq('id', id); } catch { /* migration 056 not run yet */ }
    },
    async painRows() {
      const { data, error } = await sel('pain_picked, search_query, category').not('pain_picked', 'is', null).limit(5000);
      if (error) return [];
      return (data ?? []) as { pain_picked: string; search_query: string | null; category: string | null }[];
    },
    async setStatus(ids, status, patch = {}) {
      if (!ids.length) return 0;
      const r = await leads().update({ status, next_followup_at: null, updated_at: new Date().toISOString(), ...patch }).in('id', ids).select('id');
      return r.data?.length ?? 0;
    },
    async funnel() {
      const [queued, active, sent, opened, replied, converted, optedOut, noWhatsapp, completed, total, autoBots] = await Promise.all([
        count((q) => q.eq('status', 'queued')), count((q) => q.eq('status', 'active')), count((q) => q.gte('sequence_step', 1)), count((q) => q.not('opened_at', 'is', null)),
        count((q) => q.eq('status', 'replied')), count((q) => q.eq('status', 'converted')), count((q) => q.eq('status', 'opted_out')), count((q) => q.eq('status', 'no_whatsapp')),
        count((q) => q.eq('status', 'completed')), count((q) => q), count((q) => q.eq('opt_out_reason', 'auto-reply bot')),
      ]);
      return { queued, active, sent, opened, replied, converted, optedOut, noWhatsapp, completed, total, autoBots };
    },
    async shopCount() { const r = await db.from('businesses').select('id', { count: 'exact', head: true }); return r.count ?? 0; },
    async convertByPhone(phone, businessId, userId) {
      const now = new Date().toISOString();
      const r = await scope(leads().update({ status: 'converted', converted_business_id: businessId, converted_user_id: userId, converted_at: now, next_followup_at: null, updated_at: now })
        .eq('phone_e164', phone).neq('status', 'opted_out').neq('status', 'converted')).select('id');      // a signup to Unbarmore only ever converts an UNBARMORE lead
      return r.data?.length ?? 0;
    },
    async convertByCode(code, businessId, userId) {
      const now = new Date().toISOString();
      const r = await scope(leads().update({ status: 'converted', converted_business_id: businessId, converted_user_id: userId, converted_at: now, next_followup_at: null, updated_at: now })
        .eq('code', code).neq('status', 'opted_out').neq('status', 'converted')).select('id');
      return r.data?.length ?? 0;
    },
    async convertedWithFirstEntry() {
      const { data } = await sel('business_name, phone_e164, converted_business_id, converted_at').eq('status', 'converted').not('converted_business_id', 'is', null).limit(1000);
      const rows = (data ?? []) as { business_name: string; phone_e164: string; converted_business_id: string; converted_at: string | null }[];
      const out: ConvertedLead[] = [];
      for (const part of chunk(rows, 20)) {
        const firsts = await Promise.all(part.map(async (r) => {
          const t = await db.from('transactions').select('confirmed_at').eq('business_id', r.converted_business_id).eq('status', 'confirmed').not('confirmed_at', 'is', null).order('confirmed_at', { ascending: true }).limit(1);
          return ((t.data ?? [])[0] as { confirmed_at: string } | undefined)?.confirmed_at ?? null;
        }));
        part.forEach((r, i) => out.push({ name: r.business_name, phone: r.phone_e164, convertedAt: r.converted_at ?? new Date(0).toISOString(), firstEntryAt: firsts[i]! }));
      }
      return out;
    },
    async purge(cutoffIso) {
      const gone = await scope(leads().delete().in('status', ['queued', 'active', 'completed', 'no_whatsapp']).lt('created_at', cutoffIso)).select('id');
      await scope(leads().update({ business_name: '(removed)', category: null, city_area: null, source_ref: null }).eq('status', 'opted_out').lt('created_at', cutoffIso).neq('business_name', '(removed)'));
      return gone.data?.length ?? 0;
    },
  };
}
