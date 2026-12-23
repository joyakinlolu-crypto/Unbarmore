import { paymentsLive } from './billing';

export type StopRenewalResult = 'stopped' | 'already_stopped';
const API = 'https://api.paystack.co';

/**
 * Stop a card plan from renewing (same calls as the WhatsApp STOP RENEWING in the bot). The plan already paid for keeps running to its end date; no new charge is made.
 * Paystack wants the subscription's own email token, so read it first, then disable. A plan already cancelled / non-renewing counts as stopped, so this is safe to repeat.
 */
export async function stopRenewal(subscriptionCode: string): Promise<StopRenewalResult> {
  if (!paymentsLive()) throw new Error('payments are not live');
  const headers = { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` };
  const got = await fetch(`${API}/subscription/${encodeURIComponent(subscriptionCode)}`, { headers });
  const gj = (await got.json().catch(() => null)) as { status?: boolean; message?: string; data?: { status?: string; email_token?: string } } | null;
  if (!got.ok || !gj?.status || !gj.data) throw new Error(`Paystack subscription lookup: ${gj?.message ?? got.status}`);
  if (['cancelled', 'non-renewing', 'complete', 'completed'].includes(gj.data.status ?? '')) return 'already_stopped';
  if (!gj.data.email_token) throw new Error('Paystack subscription lookup: no email token');
  const res = await fetch(`${API}/subscription/disable`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: subscriptionCode, token: gj.data.email_token }) });
  const dj = (await res.json().catch(() => null)) as { status?: boolean; message?: string } | null;
  if (!res.ok || !dj?.status) throw new Error(`Paystack disable: ${dj?.message ?? res.status}`);
  return 'stopped';
}
