import { cleanArea } from './scripts.js';
import type { RawLead } from './types.js';

/**
 * Apify client (Google Maps places scraper) and the cleaning of what it returns. The client takes `fetch` as a parameter so tests never touch the network.
 * Cost control, three layers: Apify's own `maxTotalChargeUsd` per run, our own monthly ledger (outreach_runs), and the account's usage limit set in the Apify console.
 */
export interface ApifyRun { runId: string | null; status: string; items: Record<string, unknown>[]; usd: number | null }
type Fetch = typeof fetch;
const BASE = 'https://api.apify.com/v2';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunOptions {
  token: string; actorId: string; input: Record<string, unknown>; maxChargeUsd: number;
  timeoutMs?: number; pollMs?: number; fetchImpl?: Fetch; sleepImpl?: (ms: number) => Promise<void>;
}

/** Start the actor, wait for it (never longer than timeoutMs: then it is aborted), and fetch what it found plus what it cost. */
export async function runActor(o: RunOptions): Promise<ApifyRun> {
  const f = o.fetchImpl ?? fetch, wait = o.sleepImpl ?? sleep, timeoutMs = o.timeoutMs ?? 240_000, pollMs = o.pollMs ?? 5_000;
  const headers = { Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/json' };
  const start = await f(`${BASE}/acts/${encodeURIComponent(o.actorId)}/runs?maxTotalChargeUsd=${encodeURIComponent(String(o.maxChargeUsd))}&timeout=${Math.ceil(timeoutMs / 1000)}`, { method: 'POST', headers, body: JSON.stringify(o.input) });
  if (!start.ok) throw new Error(`apify start failed: ${start.status}`);
  const run = ((await start.json()) as { data?: { id?: string; defaultDatasetId?: string; status?: string } }).data ?? {};
  if (!run.id || !run.defaultDatasetId) throw new Error('apify start returned no run');
  let status = run.status ?? 'READY', usd: number | null = null;
  const t0 = Date.now();
  while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(status)) {
    if (Date.now() - t0 > timeoutMs) { await f(`${BASE}/actor-runs/${run.id}/abort`, { method: 'POST', headers }).catch(() => undefined); status = 'ABORTED'; break; }
    await wait(pollMs);
    const r = await f(`${BASE}/actor-runs/${run.id}`, { headers });
    if (!r.ok) continue;
    const d = ((await r.json()) as { data?: { status?: string; usageTotalUsd?: number } }).data;
    if (d?.status) status = d.status;
    if (typeof d?.usageTotalUsd === 'number') usd = d.usageTotalUsd;
  }
  let items: Record<string, unknown>[] = [];
  const ds = await f(`${BASE}/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=1000`, { headers });
  if (ds.ok) { const j = await ds.json(); if (Array.isArray(j)) items = j as Record<string, unknown>[]; }
  return { runId: run.id, status, items, usd };
}

/** The actor's input for one search. `extra` (from settings) can override anything, for example to turn on a paid add-on on purpose. */
export function googleMapsInput(query: string, maxPlaces: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { searchStringsArray: [query], maxCrawledPlacesPerSearch: maxPlaces, language: 'en', countryCode: 'ng', skipClosedPlaces: true, ...extra };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const pickPhone = (i: Record<string, unknown>) => str(i.phone) ?? str(i.phoneUnformatted) ?? (Array.isArray(i.phones) ? str(i.phones[0]) : null);

/** A Google Maps place → a raw lead. Null when it has no name, no phone, or is closed. */
export function normaliseGoogleMapsItem(i: Record<string, unknown>): RawLead | null {
  if (i.permanentlyClosed === true || i.temporarilyClosed === true) return null;
  const name = str(i.title) ?? str(i.name);
  const phone = pickPhone(i);
  if (!name || !phone) return null;
  const cats = Array.isArray(i.categories) ? (i.categories as unknown[]).map(str).filter(Boolean) : [];
  const reviews = Array.isArray(i.reviews) ? (i.reviews as Record<string, unknown>[]) : [];
  const newest = reviews.map((r) => str(r.publishedAtDate)).filter((d): d is string => !!d && !Number.isNaN(Date.parse(d))).sort().pop() ?? null;
  return {
    business_name: name.slice(0, 120),
    category: str(i.categoryName) ?? cats[0] ?? null,
    city_area: [str(i.neighborhood), str(i.street)?.split(',')[0]?.trim(), str(i.city)].map(cleanArea).find((a): a is string => !!a) ?? null,
    raw_phone: phone,
    source_platform: 'google_maps',
    source_ref: str(i.placeId),
    last_active_signal: newest ? new Date(newest).toISOString() : null,
  };
}

// ───────────── spend and target choice (pure) ─────────────

/** May a run start, and with what ceiling? Stops below 20 cents left, and never lets one run take more than the run cap. */
export function planRun(a: { monthlyCapUsd: number; spentUsd: number; runCapUsd: number }): { allowed: boolean; maxChargeUsd: number; reason?: string } {
  const left = Math.round((a.monthlyCapUsd - a.spentUsd) * 10000) / 10000;
  if (left < 0.2) return { allowed: false, maxChargeUsd: 0, reason: `monthly cap reached (spent $${a.spentUsd.toFixed(2)} of $${a.monthlyCapUsd.toFixed(2)})` };
  return { allowed: true, maxChargeUsd: Math.min(a.runCapUsd, Math.floor(left * 100) / 100) };
}

/**
 * The next search to run: one never run (in the order written), else the one run longest ago BUT ONLY if that was more than `cooldownDays` ago. Google Maps gives the
 * same top places for the same search every time, so running it again soon would cost money and find nobody new. null = every search is still cooling down.
 */
export function pickTarget(targets: string[], lastRun: ReadonlyMap<string, string>, now: Date = new Date(), cooldownDays = 60): string | null {
  const never = targets.find((t) => !lastRun.has(t));
  if (never) return never;
  const cutoff = new Date(now.getTime() - cooldownDays * 86_400_000).toISOString();
  return targets.filter((t) => (lastRun.get(t) ?? '') < cutoff).sort((a, b) => (lastRun.get(a) ?? '').localeCompare(lastRun.get(b) ?? ''))[0] ?? null;
}
