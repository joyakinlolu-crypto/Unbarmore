import type { OutreachConfig } from './config.js';
import { acenookReply, renderAcenookMessage } from './acenook.js';
import { replyText, type ReplyKey } from './replies.js';
import { renderMessage } from './scripts.js';
import type { Lead, Step } from './types.js';

/** Which campaign's words to use. Everything that builds a message goes through these two, so a campaign can never speak with another's voice. */
type Voice = Pick<OutreachConfig, 'campaign' | 'verifiedWinClaim' | 'batchDeadlineClaim'> & { senderName?: string };

export const messageText = (cfg: Voice, lead: Lead, step: Step): string => (cfg.campaign === 'acenook' ? renderAcenookMessage(lead, step) : renderMessage(lead, step, cfg));
export const replyFor = (cfg: Pick<OutreachConfig, 'campaign' | 'botNumber'>, key: ReplyKey, lead: Lead): string => (cfg.campaign === 'acenook' ? acenookReply(key, lead) : replyText(key, lead, cfg.botNumber));
export const waMeFor = (cfg: Voice, lead: Lead, step: Step): string => `https://wa.me/${lead.phone_e164}?text=${encodeURIComponent(messageText(cfg, lead, step))}`;
