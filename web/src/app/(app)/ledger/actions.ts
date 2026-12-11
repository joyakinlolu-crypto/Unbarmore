'use server';
import { revalidatePath } from 'next/cache';
import { READ_ONLY_MESSAGE, requireSession } from '@/lib/auth';
import { db } from '@/lib/supabase';

export type RemoveResult = { ok: boolean; message: string };
const UUID = /^[0-9a-f-]{36}$/i;
const MAX_DAYS = 90;

/**
 * Take an older saved entry out of the books (what UNDO cannot do after 5 minutes). The database function void_batch puts back what saving it changed
 * (stock, what a customer owes), keeps the row as a record of who removed it and when, and refuses anything older than 90 days or another shop's entry.
 * Everything saved in the same message is removed together. The business comes from the signed-in session, never from the form.
 */
export async function removeEntry(_prev: RemoveResult | null, form: FormData): Promise<RemoveResult> {
  const session = await requireSession();                 // server actions are public endpoints: always re-authenticate
  if (session.readOnly) return { ok: false, message: READ_ONLY_MESSAGE };
  const id = String(form.get('id') ?? '');
  if (!UUID.test(id)) return { ok: false, message: 'I could not find that entry.' };
  const tx = await db.from('transactions').select('batch_id, status').eq('id', id).eq('business_id', session.business.id).maybeSingle();
  const row = tx.data as { batch_id: string; status: string } | null;
  if (!row) return { ok: false, message: 'I could not find that entry.' };
  if (row.status !== 'confirmed') return { ok: true, message: 'That entry is already removed.' };
  const { data, error } = await db.rpc('void_batch', { p_business_id: session.business.id, p_batch_id: row.batch_id, p_user_id: session.sub, p_reason: 'removed by the owner in the app', p_max_age_days: MAX_DAYS });
  if (error) return { ok: false, message: 'Could not remove it just now. Nothing was changed. Try again.' };
  const n = Number(data ?? 0);
  if (!n) return { ok: false, message: `It is older than ${MAX_DAYS} days, so it cannot be removed here.` };
  for (const p of ['/ledger', '/dashboard', '/charts']) revalidatePath(p);
  return { ok: true, message: n > 1 ? `Removed ${n} entries saved together. Your numbers are corrected.` : 'Removed. Your numbers are corrected.' };
}
