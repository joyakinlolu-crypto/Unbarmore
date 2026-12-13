import { isInServiceWindow } from '../db/supabase.js';
import { reply } from '../services/whatsapp.js';
import { loadOutreachConfig } from './config.js';
import { COMMAND_HINT, isForOutreach, looksLikeCommandAttempt, runOperatorCommand, parseOperatorCommand } from './commands.js';
import { runIngest, type IngestJobResult } from './ingest.js';
import { buildDrop } from './queue.js';
import { supabaseRepo } from './repo.js';

/**
 * Scheduled work (registered in jobs/cronJobs.ts) and the one entry point the WhatsApp router calls. Everything is OFF unless OUTREACH_ENABLED=true.
 * The operator is messaged through `send`, which today is the main bot's own sender (it never messages a LEAD: the founder taps each message). To use a different
 * number later, change `defaultSend` only.
 */
export const defaultSend = async (to: string, text: string): Promise<void> => { await reply(to).text(text).send(); };

/** 5:30 AM WAT: find new leads. */
export async function outreachIngestJob(): Promise<void> {
  const cfg = loadOutreachConfig();
  const r = await runIngest({ cfg, repo: supabaseRepo() });
  console.log('[outreach:ingest]', JSON.stringify(r));
}

/** 8:30 AM WAT: send the drop, but only inside the free 24-hour window. Outside it nothing is sent: the operator asks for it with DROP. */
export async function outreachDropJob(send: (to: string, text: string) => Promise<void> = defaultSend): Promise<{ sent: boolean; reason?: string }> {
  const cfg = loadOutreachConfig();
  if (!cfg.enabled || !cfg.operatorPhone) return { sent: false, reason: 'off' };
  if (!(await isInServiceWindow(cfg.operatorPhone))) { console.log('[outreach:drop] operator window closed: waiting for DROP'); return { sent: false, reason: 'window closed' }; }
  const drop = await buildDrop(supabaseRepo(), cfg);
  await send(cfg.operatorPhone, drop.text);
  return { sent: true };
}

/** What the founder reads after a search: how many places came back, how many are new leads, what it cost, and how much of the month's money is left. */
export function describeSearch(r: IngestJobResult, capUsd: number): string {
  if (!r.ran) return `⚠️ The search did not run: ${r.reason ?? 'unknown reason'}.`;
  return [
    `✅ Searched "${r.query}".`,
    `Google Maps gave ${r.found} places: ${r.added} are NEW leads${r.noPhone ? `, ${r.noPhone} had no usable mobile number` : ''}${r.known ? `, ${r.known} were already known` : ''}${r.duplicates ? `, ${r.duplicates} repeated` : ''}.`,
    `Cost: $${(r.usd ?? 0).toFixed(2)}. This month: $${(r.spentThisMonth ?? r.usd ?? 0).toFixed(2)} of $${capUsd.toFixed(2)}.`,
    r.added ? 'Send DROP to get your list.' : 'Nothing new from this search. Add more specific searches (an area, a trade) to OUTREACH_TARGETS.',
  ].join('\n');
}

/** OUTREACH RUN: answer at once, run the search in the background (it can take a few minutes), then message the result. Same cap, same cooldown, same one-at-a-time rule as the 5:30 job. */
async function startSearch(cfg: ReturnType<typeof loadOutreachConfig>, send: (to: string, text: string) => Promise<void>): Promise<string> {
  const repo = supabaseRepo();
  if (await repo.searchRunning(new Date(Date.now() - 15 * 60_000).toISOString())) return 'A search is already running. I will message you when it finishes.';
  void (async () => { const r = await runIngest({ cfg, repo }); await send(cfg.operatorPhone!, describeSearch(r, cfg.monthlyCapUsd)); })().catch((e) => console.error('[outreach:run]', e));
  return '🔎 Searching now. It can take a few minutes. I will message you the result.';
}

/** The router's hook: a text from the operator number that is an outreach command. Returns the reply text, or null when it is not for us (the message then goes on as normal). */
export async function maybeOperatorCommand(phone: string, text: string, env: Record<string, string | undefined> = process.env, send: (to: string, text: string) => Promise<void> = defaultSend): Promise<string | null> {
  const cfg = loadOutreachConfig(env);
  if (!cfg.enabled || !cfg.operatorPhone || phone !== cfg.operatorPhone) return null;     // no database work for anyone else
  const cmd = parseOperatorCommand(text);
  if (!cmd) return looksLikeCommandAttempt(text) ? COMMAND_HINT : null;
  const repo = supabaseRepo();
  if (!(await isForOutreach(cmd, repo))) return null;      // "STOP reminders" and the like: not a shop name, so it is the normal bot's
  return runOperatorCommand(cmd, repo, cfg, new Date(), { startSearch: () => startSearch(cfg, send) });
}
