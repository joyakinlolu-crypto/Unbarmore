'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { audit, endAdminSession, endViewAs, requireAdmin, startViewAs } from '@/lib/admin';
import { db } from '@/lib/supabase';
import { callBot } from '@/lib/botApi';

export async function endSessionAction() { await endAdminSession(); redirect('/admin/login'); }

/** Open a shop's real app (dashboard, charts, ledger) exactly as its owner sees it, read-only. Logged. */
export async function viewAsShop(id: string) {
  await requireAdmin();
  if (!/^[0-9a-f-]{36}$/.test(id)) redirect('/admin/shops');
  const { data } = await db.from('businesses').select('id, name').eq('id', id).maybeSingle();
  if (!data) redirect('/admin/shops');
  await audit('view_as', data as { id: string; name: string });
  await startViewAs(id);
  redirect('/dashboard');
}

/** Leave the shop view and return to its admin page. */
export async function exitViewAs(id: string) {
  await requireAdmin();
  await endViewAs();
  redirect(/^[0-9a-f-]{36}$/.test(id) ? `/admin/shops/${id}` : '/admin/shops');
}

/** Send the (edited) check-in message to the PROSPECTING line, so the chat opens from that line. The bot picks the recipient from the shop's record. Logged. */
export async function sendCheckIn(id: string, message: string): Promise<{ ok: true; to_tail: string } | { ok: false; reason: string }> {
  await requireAdmin();
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, reason: 'not_found' };
  const text = String(message ?? '').trim();
  if (text.length < 10 || text.length > 700) return { ok: false, reason: 'bad_request' };
  const { data } = await db.from('businesses').select('id, name').eq('id', id).maybeSingle();
  if (!data) return { ok: false, reason: 'not_found' };
  const { status, json } = await callBot<{ ok: true; to_tail: string } | { ok: false; reason: string }>('/internal/handoff', { business_id: id, message: text });
  const out = json && typeof json === 'object' && 'ok' in json ? json : { ok: false as const, reason: status >= 500 || status === 503 ? 'unavailable' : 'send_failed' };
  await audit('check_in', data as { id: string; name: string }, { sent: out.ok, ...(out.ok ? {} : { reason: out.reason }) });
  if (out.ok) revalidatePath('/admin');
  return out;
}

/** The admin tapped "Open on this phone", or marked a shop as messaged by hand (sent from their own phone): remembered so nobody is messaged twice by mistake. */
export async function noteCheckIn(id: string, how: 'opened' | 'marked' | 'replied'): Promise<{ ok: boolean }> {
  await requireAdmin();
  if (!/^[0-9a-f-]{36}$/.test(id) || !['opened', 'marked', 'replied'].includes(how)) return { ok: false };
  const { data } = await db.from('businesses').select('id, name').eq('id', id).maybeSingle();
  if (!data) return { ok: false };
  await audit(how === 'opened' ? 'check_in_opened' : how === 'replied' ? 'check_in_replied' : 'check_in_marked', data as { id: string; name: string });
  revalidatePath('/admin');
  return { ok: true };
}

/** Give an approved milestone reward: the bot adds it (once ever per milestone) and thanks the owner. Logged, so it is not offered again. */
export async function giveReward(id: string, milestone: string, amountNgn?: number): Promise<{ ok: true; given: string; note: 'sent' | 'held' } | { ok: false; reason: string }> {
  await requireAdmin();
  if (!/^[0-9a-f-]{36}$/.test(id) || !['habit_week', 'money_win', 'loyal_3m'].includes(milestone)) return { ok: false, reason: 'bad_request' };
  const { data } = await db.from('businesses').select('id, name').eq('id', id).maybeSingle();
  if (!data) return { ok: false, reason: 'not_found' };
  const { status, json } = await callBot<{ ok: true; given: string; note: 'sent' | 'held' } | { ok: false; reason: string }>('/internal/reward', { business_id: id, milestone, ...(amountNgn ? { amount_ngn: Math.round(amountNgn) } : {}) });
  const out = json && typeof json === 'object' && 'ok' in json ? json : { ok: false as const, reason: status >= 500 ? 'unavailable' : 'failed' };
  // "already given" also counts as given here, so it is never offered again
  if (out.ok || out.reason === 'already_given') await audit('reward_given', data as { id: string; name: string }, { milestone, ...(out.ok ? { given: out.given, note: out.note } : { already: true }) });
  revalidatePath('/admin');
  return out;
}

