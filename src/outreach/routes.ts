import type { FastifyInstance } from 'fastify';
import { loadOutreachConfig, type OutreachConfig } from './config.js';
import { supabaseRepo, type OutreachRepo } from './repo.js';
import { stepFor } from './queue.js';
import { chatLink, replyText } from './replies.js';
import { waMeUrl } from './scripts.js';

/**
 * GET /o/<code>: the short link in the daily drop. It opens WhatsApp on that lead with the right message already typed, and records that the link was opened.
 * It is a redirect, not a page: no lead details are ever shown. A code that is wrong, or a lead that is no longer active (replied, signed up, opted out, not on
 * WhatsApp, sequence finished), gets a plain answer and NO redirect, so the phone number is never given out. Link previews (WhatsApp, Facebook, search bots)
 * are redirected but not counted as "opened".
 */
const BOT_UA = /facebookexternalhit|whatsapp|twitterbot|telegrambot|slackbot|linkedinbot|discordbot|bingbot|googlebot|crawler|spider|preview|curl|wget|python-requests|headless/i;
export const looksHuman = (ua: string | undefined) => !!ua && /mozilla|chrome|safari|android|iphone|okhttp/i.test(ua) && !BOT_UA.test(ua);
const CODE = /^[a-z2-9]{8}$/;

export function registerOutreachRoutes(app: FastifyInstance, deps: { repo?: OutreachRepo; cfg?: () => OutreachConfig; now?: () => Date } = {}): void {
  app.get('/o/:code', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, res) => {
    const cfg = (deps.cfg ?? (() => loadOutreachConfig()))();
    res.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow');
    const code = String((req.params as { code?: string }).code ?? '');
    if (!cfg.enabled || !CODE.test(code)) return res.code(404).type('text/plain').send('Not found');
    const repo = deps.repo ?? supabaseRepo();
    const lead = await repo.byCode(code);
    if (!lead) return res.code(404).type('text/plain').send('Not found');
    const nudge = lead.status === 'replied' && !!lead.next_followup_at;        // answered, never asked for the link: its one check-in
    if (!nudge && (!['queued', 'active'].includes(lead.status) || lead.sequence_step >= 3)) return res.code(200).type('text/plain').send('This contact is no longer active.');
    if (looksHuman(req.headers['user-agent'])) await repo.markOpened(lead.id, (deps.now?.() ?? new Date()).toISOString()).catch(() => undefined);
    return res.redirect(nudge ? chatLink(lead, replyText('nudge', lead, cfg.botNumber)) : waMeUrl(lead, stepFor(lead), cfg), 302);
  });
}
