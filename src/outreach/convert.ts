import { db } from '../db/supabase.js';
import { supabaseRepo, type OutreachRepo } from './repo.js';

/**
 * A prospect signed up: the number that created the shop matches a lead, so the lead becomes "converted" and follow-ups stop. Called from createBusiness().
 * It NEVER throws and never slows signup much: one small update, and if the outreach tables do not exist (migration 042 not run) it quietly does nothing.
 */
export async function markLeadConverted(phone: string, businessId: string, repo: OutreachRepo = supabaseRepo()): Promise<number> {
  try {
    const u = await db.from('business_users').select('id').eq('business_id', businessId).eq('phone_number', phone).maybeSingle();
    return await repo.convertByPhone(phone, businessId, ((u.data as { id?: string } | null)?.id) ?? null);
  } catch { return 0; }
}

/** The lead code inside a tagged first message: "Hi #outreach k7m2p9xa". null when there is none. Pure. */
export const extractOutreachCode = (text: string): string | null => text.match(/#outreach[\s:,-]+([a-z2-9]{8})\b/i)?.[1]?.toLowerCase() ?? null;

/**
 * The owner signed up from the lead's own setup link but from a DIFFERENT phone than the one Google Maps showed: the code in the first message still ties the
 * shop to the lead. Does nothing if the phone already matched (the lead is already converted), the code is unknown, or the lead opted out. NEVER throws.
 */
export async function markLeadConvertedFromText(text: string, phone: string, businessId: string, repo: OutreachRepo = supabaseRepo()): Promise<number> {
  try {
    const code = extractOutreachCode(text);
    if (!code) return 0;
    const u = await db.from('business_users').select('id').eq('business_id', businessId).eq('phone_number', phone).maybeSingle();
    return await repo.convertByCode(code, businessId, ((u.data as { id?: string } | null)?.id) ?? null);
  } catch { return 0; }
}
