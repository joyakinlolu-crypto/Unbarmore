import { googleMapsInput, normaliseGoogleMapsItem, pickTarget, planRun, runActor, type ApifyRun } from './apify.js';
import type { OutreachConfig } from './config.js';
import { isWrongMarket } from './acenook.js';
import { firstNgMobile } from './phone.js';
import { newCode, type OutreachRepo } from './repo.js';
import type { NewLead, RawLead, Segment } from './types.js';

export interface IngestResult { found: number; noPhone: number; known: number; duplicateInBatch: number; added: number; blocked?: number }

/** Clean the numbers, drop everything that is not a Nigerian mobile, drop everyone we already know (owners, staff, anyone who has messaged the bot, earlier leads), keep the rest. */
export async function ingestRaw(raws: RawLead[], repo: OutreachRepo, makeCode: () => string = newCode, searchQuery: string | null = null, segment: Segment | null = null, block: RegExp | null = null): Promise<IngestResult> {
  const r: IngestResult = { found: raws.length, noPhone: 0, known: 0, duplicateInBatch: 0, added: 0 };
  if (block) r.blocked = 0;
  const byPhone = new Map<string, NewLead>();
  const usedRefs = new Set<string>();
  for (const raw of raws) {
    if (block && isWrongMarket(raw.business_name, raw.category, block)) { r.blocked!++; continue; }          // halls, event planners, caterers... never become leads
    const phone = firstNgMobile(raw.raw_phone);
    if (!phone) { r.noPhone++; continue; }
    if (byPhone.has(phone) || (raw.source_ref && usedRefs.has(raw.source_ref))) { r.duplicateInBatch++; continue; }
    if (raw.source_ref) usedRefs.add(raw.source_ref);
    const { raw_phone: _drop, ...rest } = raw;
    byPhone.set(phone, { ...rest, phone_e164: phone, code: makeCode(), ...(searchQuery ? { search_query: searchQuery } : {}), ...(segment ? { segment } : {}) });
  }
  const known = await repo.knownPhones([...byPhone.keys()]);
  const fresh = [...byPhone.values()].filter((l) => { if (known.has(l.phone_e164)) { r.known++; return false; } return true; });
  r.added = fresh.length ? await repo.insertLeads(fresh) : 0;
  return r;
}

/** Midnight (Nigerian time) at the start of this month, as a UTC instant: the start of the month the spend cap counts from. */
export const monthStartWat = (now: Date): string => { const w = new Date(now.getTime() + 3_600_000); return new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), 1) - 3_600_000).toISOString(); };

/** The Railway variable that holds this campaign's searches (named in messages so the founder knows where to add one). */
export const targetsVar = (cfg: Pick<OutreachConfig, 'campaign'>): string => (cfg.campaign === 'acenook' ? 'ACENOOK_TARGETS' : 'OUTREACH_TARGETS');

export interface IngestJobResult { blocked?: number; ran: boolean; reason?: string; query?: string; found?: number; added?: number; usd?: number; purged?: number; noPhone?: number; known?: number; duplicates?: number; spentThisMonth?: number }

/**
 * One scheduled search: pick the target searched longest ago, check the month's spend, run Apify with a hard ceiling, clean and save what came back, record what it cost.
 * If Apify does not report a cost, the run is booked at its ceiling (the safe direction). Old leads are deleted after the retention period (opt-outs are kept).
 */
export async function runIngest(deps: { cfg: OutreachConfig; repo: OutreachRepo; now?: Date; run?: (o: Parameters<typeof runActor>[0]) => Promise<ApifyRun> }): Promise<IngestJobResult> {
  const { cfg, repo } = deps, now = deps.now ?? new Date(), run = deps.run ?? runActor;
  if (!cfg.enabled) return { ran: false, reason: 'outreach is switched off' };
  const purged = await repo.purge(new Date(now.getTime() - cfg.retentionDays * 86_400_000).toISOString()).catch(() => 0);
  if (!cfg.apifyToken) return { ran: false, reason: 'no Apify token set', purged };
  if (!cfg.targets.length) return { ran: false, reason: `no search targets set (${targetsVar(cfg)})`, purged };
  if (await repo.searchRunning(new Date(now.getTime() - 15 * 60_000).toISOString())) return { ran: false, reason: 'a search is already running', purged };
  const target = pickTarget(cfg.targets, await repo.lastRunByQuery(), now, cfg.searchCooldownDays);
  if (!target) return { ran: false, reason: `every search was run in the last ${cfg.searchCooldownDays} days (the same search finds the same places). Add new searches to ${targetsVar(cfg)}`, purged };
  const plan = planRun({ monthlyCapUsd: cfg.monthlyCapUsd, spentUsd: await repo.monthSpendUsd(monthStartWat(now)), runCapUsd: cfg.runCapUsd });
  if (!plan.allowed) return { ran: false, reason: plan.reason, query: target, purged };
  const id = await repo.startRun(target);
  try {
    const out = await run({ token: cfg.apifyToken, actorId: cfg.actorId, input: googleMapsInput(target, cfg.maxPlacesPerRun, cfg.extraInput), maxChargeUsd: plan.maxChargeUsd });
    const raws = out.items.map(normaliseGoogleMapsItem).filter((x): x is RawLead => !!x);
    const res = await ingestRaw(raws, repo, undefined, target, cfg.segments?.[target] ?? null, cfg.blockPattern ?? null);
    const usd = out.usd ?? plan.maxChargeUsd;
    if (id) await repo.finishRun(id, { status: out.status, items_found: out.items.length, leads_added: res.added, usd, apify_run_id: out.runId });
    return { ran: true, query: target, found: out.items.length, added: res.added, usd, purged, noPhone: res.noPhone, known: res.known, duplicates: res.duplicateInBatch, blocked: res.blocked, spentThisMonth: (await repo.monthSpendUsd(monthStartWat(now)).catch(() => 0)) };
  } catch (err) {
    if (id) await repo.finishRun(id, { status: `ERROR: ${String((err as Error)?.message ?? err).slice(0, 80)}`, items_found: 0, leads_added: 0, usd: 0, apify_run_id: null }).catch(() => undefined);
    return { ran: false, reason: `run failed: ${String((err as Error)?.message ?? err).slice(0, 120)}`, query: target, purged };
  }
}
