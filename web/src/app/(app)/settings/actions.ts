'use server';
import { revalidatePath } from 'next/cache';
import { READ_ONLY_MESSAGE, requireSession } from '@/lib/auth';
import { db } from '@/lib/supabase';
import { bankDetailsOk } from '@/lib/bankDetails';

export type SaveResult = { ok: boolean; message: string };
const THEMES = ['clean_minimalist', 'luxury_boutique', 'outdoor_lifestyle'];

export async function saveProfile(_prev: SaveResult | null, form: FormData): Promise<SaveResult> {
  const session = await requireSession(); // server actions are public endpoints: always re-authenticate
  if (session.readOnly) return { ok: false, message: READ_ONLY_MESSAGE };
  const b = session.business;
  const name = String(form.get('name') ?? '').replace(/\s+/g, ' ').trim();
  const rc = String(form.get('rc') ?? '').trim().replace(/^RC\s*/i, '');
  const theme = String(form.get('theme') ?? b.studio_theme);

  if (name.length < 2 || name.length > 80) return { ok: false, message: 'Business name must be 2–80 characters.' };
  if (rc && !/^\d{4,8}$/.test(rc)) return { ok: false, message: 'RC number should be 4–8 digits.' };
  if (!THEMES.includes(theme)) return { ok: false, message: 'Pick a valid studio theme.' };
  if (theme !== b.studio_theme && b.subscription_tier === 'free_limited') return { ok: false, message: 'Choosing a video theme is on Starter and Growth. Send PLANS on WhatsApp to unlock it.' };

  const { error } = await db.from('businesses').update({ name, rc_number: rc || null, studio_theme: theme, updated_at: new Date().toISOString() }).eq('id', b.id);
  if (error) return { ok: false, message: 'Could not save. Try again.' };
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Saved ✅ New receipts and videos will use this.' };
}

/** The bank details printed as "Pay to" on every invoice (the same field as MY ACCOUNT on WhatsApp). Empty clears it. */
export async function savePayDetails(_prev: SaveResult | null, form: FormData): Promise<SaveResult> {
  const session = await requireSession();
  if (session.readOnly) return { ok: false, message: READ_ONLY_MESSAGE };
  const text = String(form.get('pay') ?? '').replace(/\s+/g, ' ').trim();
  if (text && (text.length > 160 || !bankDetailsOk(text))) return { ok: false, message: 'Put the bank and the 10-digit account number, like: GTBank 0123456789 Ada Fabrics.' };
  const { error } = await db.from('businesses').update({ pay_details: text || null, updated_at: new Date().toISOString() }).eq('id', session.business.id);
  if (error) return { ok: false, message: 'Could not save. Try again.' };
  revalidatePath('/', 'layout');
  return { ok: true, message: text ? 'Saved ✅ Every new invoice now shows where to pay.' : 'Removed. New invoices will not show bank details.' };
}
