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
