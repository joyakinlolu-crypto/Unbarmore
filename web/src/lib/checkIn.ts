import type { ShopStatus } from './adminMetrics';

/**
 * The check-in message the admin sends a shop, chosen by what the shop has actually done (approved wording). The admin can change it before sending.
 * Pure. `sender` is the founder's first name (OUTREACH_SENDER_NAME, else Joy).
 */
export function checkInMessage(s: { name: string; status: ShopStatus; ageDays: number }, sender = 'Joy'): string {
  const n = Math.max(1, s.ageDays);
  const ago = `${n} day${n === 1 ? '' : 's'} ago`;
  if (s.status === 'never_started' || (s.status === 'new' && s.ageDays >= 1)) {
    return n <= 3
      ? `Hi ${s.name}, this is ${sender} from Unbarmore. I saw you signed up ${ago} but nothing is recorded yet. Is something in the way? The quickest start is a voice note to the bot, like "sold 2 bags of rice 30k cash". Tell me what you sell and I will show you exactly what to send.`
      : `Hi ${s.name}, ${sender} from Unbarmore here. You signed up ${ago} and nothing is recorded yet, so I want to ask honestly: what stopped you? Was it time, not sure how to use it, or it does not fit your business? Any answer helps me, and if you are not sure how, I can walk you through it in 2 minutes.`;
  }
  if (s.status === 'stalled') {
    return `Hi ${s.name}, ${sender} from Unbarmore. You were recording for a while and then it stopped. Did something go wrong, or did it not help enough? Your records are all still safe.`;
  }
  return `Hi ${s.name}, this is ${sender} from Unbarmore. `;
}

export const checkInSender = (): string => (process.env.OUTREACH_SENDER_NAME ?? '').trim().slice(0, 30) || 'Joy';

/** What the admin is told after "Send to my prospecting line". */
export function handoffNote(r: { ok: true; to_tail: string } | { ok: false; reason: string }): string {
  if (r.ok) return `Sent to your prospecting line. Open WhatsApp on that line and tap the link to chat with …${r.to_tail}.`;
  switch (r.reason) {
    case 'window_closed': return 'Your prospecting line has not messaged the bot in the last 24 hours, so WhatsApp will not let the bot send to it. Send "Hi" to the bot from that line, then try again.';
    case 'no_line': return 'No prospecting line is set. In Railway, set OUTREACH_OPERATOR_PHONE to that line (like 23481…), then try again.';
    case 'not_found': return 'This shop has no WhatsApp number on record.';
    case 'unavailable': return 'The bot could not be reached. Try again in a minute.';
    default: return 'That did not send. Try again in a minute.';
  }
}
