import type { FastifyInstance } from 'fastify';
import { LAST_STEP } from './types.js';
import { configForCampaign, type OutreachConfig } from './config.js';
import { supabaseRepo, type OutreachRepo } from './repo.js';
import { stepFor } from './queue.js';
import { replyFor, waMeFor } from './messages.js';
import { chatLink, parseReplyKey } from './replies.js';

/**
 * GET /o/<code>: the short link in the daily drop. It opens WhatsApp on that lead with the right message already typed, and records that the link was opened.
 * It is a redirect, not a page: no lead details are ever shown. A code that is wrong, or a lead that is no longer active (replied, signed up, opted out, not on
 * WhatsApp, sequence finished), gets a plain answer and NO redirect, so the phone number is never given out. Link previews (WhatsApp, Facebook, search bots)
 * are redirected but not counted as "opened".
 */
const BOT_UA = /facebookexternalhit|whatsapp|twitterbot|telegrambot|slackbot|linkedinbot|discordbot|bingbot|googlebot|crawler|spider|preview|curl|wget|python-requests|headless/i;
export const looksHuman = (ua: string | undefined) => !!ua && /mozilla|chrome|safari|android|iphone|okhttp/i.test(ua) && !BOT_UA.test(ua);
const CODE = /^[a-z2-9]{8}$/;

export function registerOutreachRoutes(app: FastifyInstance, deps: { repo?: OutreachRepo; cfg?: (campaign?: string) => OutreachConfig; now?: () => Date } = {}): void {
  const cfgFor = (campaign?: string) => (deps.cfg ?? configForCampaign)(campaign);      // each lead is answered in the voice (and under the switches) of ITS campaign
  /** GET /o/<code>/<answer>: the tap link REPLY gives the founder. Opens that lead's chat with that answer typed. Never for someone who opted out (except the goodbye after "no"), is not on WhatsApp, or already signed up. */
  app.get('/o/:code/:key', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, res) => {
    res.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow');
    const { code = '', key: rawKey = '' } = req.params as { code?: string; key?: string };
    const key = parseReplyKey(String(rawKey));
    if (!CODE.test(String(code)) || !key) return res.code(404).type('text/plain').send('Not found');
    const lead = await (deps.repo ?? supabaseRepo()).byCodeAny(String(code));
    const cfg = cfgFor(lead?.campaign);
    if (!lead || !cfg.enabled) return res.code(404).type('text/plain').send('Not found');
    const goodbye = key === 'no' && lead.status === 'opted_out';
    if (!goodbye && ['opted_out', 'no_whatsapp', 'converted'].includes(lead.status)) return res.code(200).type('text/plain').send('This contact is no longer active.');
    return res.redirect(chatLink(lead, replyFor(cfg, key, lead)), 302);
  });

  app.get('/o/:code', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, res) => {
    res.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow');
    const code = String((req.params as { code?: string }).code ?? '');
    if (!CODE.test(code)) return res.code(404).type('text/plain').send('Not found');
    const repo = deps.repo ?? supabaseRepo();
    const lead = await repo.byCodeAny(code);
    const cfg = cfgFor(lead?.campaign);
    if (!lead || !cfg.enabled) return res.code(404).type('text/plain').send('Not found');
    const nudge = lead.status === 'replied' && !!lead.next_followup_at;        // answered and not signed up: its one check-in
    if (!nudge && (!['queued', 'active'].includes(lead.status) || lead.sequence_step >= LAST_STEP)) return res.code(200).type('text/plain').send('This contact is no longer active.');
    if (looksHuman(req.headers['user-agent'])) await repo.markOpened(lead.id, (deps.now?.() ?? new Date()).toISOString()).catch(() => undefined);
    return res.redirect(nudge ? chatLink(lead, replyFor(cfg, 'nudge', lead)) : waMeFor(cfg, lead, stepFor(lead)), 302);
  });
}
