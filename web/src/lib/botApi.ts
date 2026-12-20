import 'server-only';

/** The website asks the WhatsApp side to do the work that has to follow the same rules as WhatsApp (recording an entry). Server to server, with a shared key. */
export const botConfigured = (): boolean => !!process.env.BOT_URL && !!process.env.INTERNAL_ALERT_KEY;

export async function callBot<T>(path: string, body: unknown, timeoutMs = 20_000): Promise<{ status: number; json: T | null }> {
  const url = process.env.BOT_URL, key = process.env.INTERNAL_ALERT_KEY;
  if (!url || !key) return { status: 503, json: null };
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}${path}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', 'x-internal-key': key }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => null)) as T | null };
  } catch { return { status: 502, json: null }; }
}
