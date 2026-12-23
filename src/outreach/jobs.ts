import { isInServiceWindow } from '../db/supabase.js';
import { reply } from '../services/whatsapp.js';
import { loadAcenookConfig, loadOutreachConfig, type OutreachConfig } from './config.js';
import { COMMAND_HINT, isForOutreach, looksLikeCommandAttempt, runOperatorCommand, parseOperatorCommand } from './commands.js';
import { runIngest, targetsVar, type IngestJobResult } from './ingest.js';
import { buildDrop, type DropPart } from './queue.js';
import { campaignsScoped, supabaseRepo } from './repo.js';

/**
 * Scheduled work (registered in jobs/cronJobs.ts) and the one entry point the WhatsApp router calls. Everything is OFF unless OUTREACH_ENABLED=true.
 * The operator is messaged through `send`, which today is the main bot's own sender (it never messages a LEAD: the founder taps each message). To use a different
 * number later, change `defaultSend` only.
 */
export const defaultSend = async (to: string, text: string): Promise<void> => { await reply(to).text(text).send(); };

/** Each campaign has its own repo: its leads, drops, searches, spend and stats are never mixed with another's. */
const repoFor = (cfg: OutreachConfig, env: Record<string, string | undefined> = process.env) => supabaseRepo(cfg.campaign, { scoped: campaignsScoped(env) });

/** 5:30 AM WAT: find new leads. */
export async function outreachIngestJob(): Promise<void> {
  for (const cfg of [loadOutreachConfig(), loadAcenookConfig()].filter((c) => c.enabled)) {          // each campaign searches on its own list and its own budget
    const r = await runIngest({ cfg, repo: repoFor(cfg) });
    console.log(`[outreach:ingest${cfg.campaign === 'unbarmore' ? '' : `:${cfg.campaign}`}]`, JSON.stringify(r));
  }
}

/** 8:30 AM WAT (part 1) and 2:30 PM WAT (part 2): send the day's list in two halves, but only inside the free 24-hour window. Outside it nothing is sent: the operator asks for it with DROP. */
export async function outreachDropJob(send: (to: string, text: string) => Promise<void> = defaultSend, part: DropPart = 'all'): Promise<{ sent: boolean; reason?: string }> {
  const all = [loadOutreachConfig(), loadAcenookConfig()].filter((c) => c.enabled && !!c.operatorPhone);
  if (!all.length) return { sent: false, reason: 'off' };
  let sent = false; let reason: string | undefined;
  for (const cfg of all) {
    if (!(await isInServiceWindow(cfg.operatorPhone!))) { console.log(`[outreach:drop:${cfg.campaign}] operator window closed: waiting for DROP`); reason ??= 'window closed'; continue; }
    const drop = await buildDrop(repoFor(cfg), cfg, new Date(), part);
    if (part === 'pm' && !drop.leads.length) { reason ??= 'nothing for the afternoon'; continue; }       // no empty afternoon message
    await send(cfg.operatorPhone!, drop.text);
    sent = true;
  }
  return sent ? { sent: true } : { sent: false, reason };
}

/** What the founder reads after a search: how many places came back, how many are new leads, what it cost, and how much of the month's money is left. */
export function describeSearch(r: IngestJobResult, capUsd: number, targetsName = 'OUTREACH_TARGETS'): string {
  if (!r.ran) return `⚠️ The search did not run: ${r.reason ?? 'unknown reason'}.`;
  return [
    `✅ Searched "${r.query}".`,
    `Google Maps gave ${r.found} places: ${r.added} are NEW leads${r.noPhone ? `, ${r.noPhone} had no usable mobile number` : ''}${r.blocked ? `, ${r.blocked} were the wrong kind of business (halls, event venues, caterers...) and were left out` : ''}${r.known ? `, ${r.known} were already known` : ''}${r.duplicates ? `, ${r.duplicates} repeated` : ''}.`,
    `Cost: $${(r.usd ?? 0).toFixed(2)}. This month: $${(r.spentThisMonth ?? r.usd ?? 0).toFixed(2)} of $${capUsd.toFixed(2)}.`,
    r.added ? 'Send DROP to get your list.' : `Nothing new from this search. Add more specific searches (an area, a trade) to ${targetsName}.`,
  ].join('\n');
}

/** OUTREACH RUN: answer at once, run the search in the background (it can take a few minutes), then message the result. Same cap, same cooldown, same one-at-a-time rule as the 5:30 job. */
async function startSearch(cfg: OutreachConfig, send: (to: string, text: string) => Promise<void>, env: Record<string, string | undefined> = process.env): Promise<string> {
  const repo = repoFor(cfg, env);
  if (await repo.searchRunning(new Date(Date.now() - 15 * 60_000).toISOString())) return 'A search is already running. I will message you when it finishes.';
  void (async () => { const r = await runIngest({ cfg, repo }); await send(cfg.operatorPhone!, describeSearch(r, cfg.monthlyCapUsd, targetsVar(cfg))); })().catch((e) => console.error('[outreach:run]', e));
  return '🔎 Searching now. It can take a few minutes. I will message you the result.';
}

/** The router's hook: a text from the operator number that is an outreach command. Returns the reply text, or null when it is not for us (the message then goes on as normal). */
export async function maybeOperatorCommand(phone: string, text: string, env: Record<string, string | undefined> = process.env, send: (to: string, text: string) => Promise<void> = defaultSend): Promise<string | null> {
  const cfg = [loadOutreachConfig(env), loadAcenookConfig(env)].find((c) => c.enabled && !!c.operatorPhone && c.operatorPhone === phone);      // which campaign this number runs
  if (!cfg) return null;                                  // no database work for anyone else
  const cmd = parseOperatorCommand(text);
  if (!cmd) return looksLikeCommandAttempt(text) ? COMMAND_HINT : null;
  const repo = repoFor(cfg, env);
  if (!(await isForOutreach(cmd, repo))) return null;      // "STOP reminders" and the like: not a shop name, so it is the normal bot's
  return runOperatorCommand(cmd, repo, cfg, new Date(), { startSearch: () => startSearch(cfg, send, env), env });
}
