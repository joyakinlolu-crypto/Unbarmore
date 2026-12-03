/**
 * WhatsApp refused a message. The raw text ("WhatsApp API 400: …") means nothing to a shop owner, and the admin alert used to say only "could not be
 * delivered". This turns the error into a plain reason, so the cause is known without digging through logs. Pure.
 */
export type SendFailureKind = 'window' | 'undeliverable' | 'media' | 'auth' | 'rate' | 'network' | 'unknown';

export function explainSendFailure(message: string | null | undefined, code?: number | null): { kind: SendFailureKind; plain: string } {
  const m = String(message ?? '');
  if (code === 131047 || /re-?engage|24 hours|outside the allowed window|more than 24/i.test(m)) return { kind: 'window', plain: 'Their 24-hour chat window had closed, so WhatsApp only allows an approved template message' };
  if (code === 131026 || /undeliverable|not a valid whatsapp|not in allowed list|blocked/i.test(m)) return { kind: 'undeliverable', plain: 'WhatsApp could not deliver to this number (not on WhatsApp, an old app version, or they blocked the business)' };
  if (code === 131052 || code === 131053 || /media|video|file|url|download/i.test(m)) return { kind: 'media', plain: 'WhatsApp could not fetch or accept the video file' };
  if (code === 190 || code === 10 || /access token|oauth|permission|session has expired/i.test(m)) return { kind: 'auth', plain: 'The WhatsApp access token is expired or lacks permission (this would affect EVERY message: fix it now)' };
  if (code === 130429 || code === 131056 || code === 80007 || /\b429\b|rate limit|too many/i.test(m)) return { kind: 'rate', plain: 'WhatsApp is limiting how fast we send (to this person, or overall)' };
  if (/fetch failed|econnreset|etimedout|network/i.test(m)) return { kind: 'network', plain: 'A network problem between our server and WhatsApp' };
  return { kind: 'unknown', plain: 'WhatsApp refused it for a reason we do not recognise' };
}
