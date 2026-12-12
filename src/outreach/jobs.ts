import { isInServiceWindow } from '../db/supabase.js';
import { reply } from '../services/whatsapp.js';
import { loadOutreachConfig } from './config.js';
import { runOperatorCommand, parseOperatorCommand } from './commands.js';
import { runIngest } from './ingest.js';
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

/** The router's hook: a text from the operator number that is an outreach command. Returns the reply text, or null when it is not for us (the message then goes on as normal). */
export async function maybeOperatorCommand(phone: string, text: string, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const cfg = loadOutreachConfig(env);
  if (!cfg.enabled || !cfg.operatorPhone || phone !== cfg.operatorPhone) return null;     // no database work for anyone else
  const cmd = parseOperatorCommand(text);
  return cmd ? runOperatorCommand(cmd, supabaseRepo(), cfg) : null;
}
