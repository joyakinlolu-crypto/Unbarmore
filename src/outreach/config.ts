/**
 * Everything the outreach engine can be told, from environment variables. Pure: pass in the environment (tests do) so nothing here reads global state.
 * OFF unless OUTREACH_ENABLED=true. The two "claim" lines are EMPTY by default and only ever filled with something real and verified.
 */
export interface OutreachConfig {
  /** 'unbarmore' (the original engine) or 'acenook' (honey and palm oil). Decides the messages, the stats and which leads this config may touch. */
  campaign: 'unbarmore' | 'acenook';
  /** For a product campaign: which product line each search is for (search text -> 'honey' | 'palm' | 'both'). Empty for Unbarmore. */
  segments: Record<string, 'honey' | 'palm' | 'both'>;
  /** Listings whose Google Maps category or name matches this are the wrong kind of business and are dropped when a search is read (Acenook only). */
  blockPattern: RegExp | null;
  /** The first name that signs the first message ("This is Joy from Unbarmore"). */
  senderName: string;
  enabled: boolean;
  operatorPhone: string | null;
  linkBase: string | null;
  /** Why linkBase is unusable (not set, or still an example address), or null when it is fine. */
  linkBaseProblem: string | null;
  botNumber: string | null;
  apifyToken: string | null;
  actorId: string;
  targets: string[];
  batchSize: number;
  monthlyCapUsd: number;
  runCapUsd: number;
  maxPlacesPerRun: number;
  verifiedWinClaim: string;
  batchDeadlineClaim: string;
  retentionDays: number;
  searchCooldownDays: number;
  extraInput: Record<string, unknown>;
}
type Env = Record<string, string | undefined>;

/** The public address of this server, checked: a real https address, not an example someone copied (such as "https://something.up.railway.app" or "YOUR-RAILWAY-ADDRESS"). */
export function linkBaseFrom(raw: string | undefined): { linkBase: string | null; linkBaseProblem: string | null } {
  const v = (raw ?? '').trim().replace(/\/+$/, '');
  if (!v) return { linkBase: null, linkBaseProblem: 'OUTREACH_LINK_BASE is not set' };
  if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?$/i.test(v) || /something|your[-_ ]|example|xxxx|placeholder|localhost|railway-address/i.test(v)) return { linkBase: null, linkBaseProblem: `OUTREACH_LINK_BASE (${v.slice(0, 50)}) is not a real address` };
  return { linkBase: v, linkBaseProblem: null };
}
const num = (v: string | undefined, d: number, min: number, max: number) => { const n = Number(v); return Number.isFinite(n) && v !== undefined && v !== '' ? Math.min(max, Math.max(min, n)) : d; };

export function loadOutreachConfig(e: Env = process.env): OutreachConfig {
  const digits = (v: string | undefined) => (v ?? '').replace(/\D/g, '');
  let op = digits(e.OUTREACH_OPERATOR_PHONE);
  if (op.length === 11 && op.startsWith('0')) op = `234${op.slice(1)}`;
  let extra: Record<string, unknown> = {};
  try { const j = e.OUTREACH_APIFY_INPUT_EXTRA ? JSON.parse(e.OUTREACH_APIFY_INPUT_EXTRA) : {}; if (j && typeof j === 'object' && !Array.isArray(j)) extra = j as Record<string, unknown>; } catch { /* ignored: a bad extra input must not stop the engine */ }
  return {
    campaign: 'unbarmore',
    segments: {},
    blockPattern: null,
    senderName: (e.OUTREACH_SENDER_NAME ?? '').trim().slice(0, 30) || 'Joy',
    enabled: (e.OUTREACH_ENABLED ?? '').toLowerCase() === 'true',
    operatorPhone: /^234\d{10}$/.test(op) ? op : null,
    ...linkBaseFrom(e.OUTREACH_LINK_BASE),
    botNumber: digits(e.WHATSAPP_DISPLAY_NUMBER) || null,
    apifyToken: (e.APIFY_API_TOKEN ?? '').trim() || null,
    actorId: (e.OUTREACH_APIFY_ACTOR ?? '').trim() || 'compass~crawler-google-places',
    targets: (e.OUTREACH_TARGETS ?? '').split(/[;\n]+/).map((t) => t.trim()).filter(Boolean),
    batchSize: Math.round(num(e.OUTREACH_DAILY_BATCH, 20, 1, 50)),
    monthlyCapUsd: num(e.OUTREACH_APIFY_MONTHLY_CAP_USD, 5, 0, 1000),
    runCapUsd: num(e.OUTREACH_APIFY_RUN_CAP_USD, 1, 0, 100),
    maxPlacesPerRun: Math.round(num(e.OUTREACH_MAX_PLACES_PER_RUN, 40, 1, 500)),
    verifiedWinClaim: (e.VERIFIED_WIN_CLAIM ?? '').trim(),
    batchDeadlineClaim: (e.BATCH_DEADLINE_CLAIM ?? '').trim(),
    retentionDays: Math.round(num(e.OUTREACH_RETENTION_DAYS, 90, 7, 3650)),
    searchCooldownDays: Math.round(num(e.OUTREACH_SEARCH_COOLDOWN_DAYS, 60, 1, 365)),
    extraInput: extra,
  };
}

import { blockPatternFrom } from './acenook.js';

/**
 * The Acenook campaign (Oyin Ado honey, EPO palm oil), from its OWN settings so it never shares a number, a search list, a spending limit or stats with Unbarmore:
 *   ACENOOK_OUTREACH_ENABLED=true, ACENOOK_OPERATOR_PHONE (the second WhatsApp number), ACENOOK_TARGETS (lines "search | honey", "search | palm" or "search | both"),
 *   ACENOOK_DAILY_BATCH (default 15: a newer number starts slower), ACENOOK_APIFY_MONTHLY_CAP_USD (default 3).
 * The Apify token, the link address and the search settings are shared. Its phone number must differ from Unbarmore's, otherwise it stays off.
 */
export function loadAcenookConfig(e: Env = process.env): OutreachConfig {
  const base = loadOutreachConfig({
    ...e,
    OUTREACH_ENABLED: e.ACENOOK_OUTREACH_ENABLED,
    OUTREACH_OPERATOR_PHONE: e.ACENOOK_OPERATOR_PHONE,
    OUTREACH_TARGETS: '',
    OUTREACH_DAILY_BATCH: e.ACENOOK_DAILY_BATCH ?? '15',
    OUTREACH_APIFY_MONTHLY_CAP_USD: e.ACENOOK_APIFY_MONTHLY_CAP_USD ?? '3',
    VERIFIED_WIN_CLAIM: '',
    BATCH_DEADLINE_CLAIM: '',
  });
  const segments: OutreachConfig['segments'] = {}; const targets: string[] = [];
  for (const line of (e.ACENOOK_TARGETS ?? '').split(/[;\n]+/).map((t) => t.trim()).filter(Boolean)) {
    const [q, seg] = line.split('|').map((x) => x.trim());
    if (!q) continue;
    targets.push(q); segments[q] = seg === 'honey' || seg === 'palm' ? seg : 'both';
  }
  const unbarmorePhone = loadOutreachConfig(e).operatorPhone;
  const sameNumber = !!base.operatorPhone && base.operatorPhone === unbarmorePhone;
  return { ...base, campaign: 'acenook', segments, targets, blockPattern: blockPatternFrom(e.ACENOOK_BLOCK_EXTRA), enabled: base.enabled && !sameNumber, operatorPhone: sameNumber ? null : base.operatorPhone };
}

/** Every campaign that is switched on and has its own operator number. */
export function enabledCampaigns(e: Env = process.env): OutreachConfig[] {
  return [loadOutreachConfig(e), loadAcenookConfig(e)].filter((c) => c.enabled && !!c.operatorPhone);
}

/** The settings for a lead's campaign (used by the tap links, which only know the lead). Unknown campaigns fall back to Unbarmore. */
export const configForCampaign = (campaign: string | undefined | null, e: Env = process.env): OutreachConfig => (campaign === 'acenook' ? loadAcenookConfig(e) : loadOutreachConfig(e));
