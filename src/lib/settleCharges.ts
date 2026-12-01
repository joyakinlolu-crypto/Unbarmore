import { settleScope } from '../db/supabase.js';
import { alertAdmin } from './alerts.js';

/**
 * Settles a unit of work's charges (they become final). A brief database blip must not leave finished work charged-but-unsettled (the stale-charge
 * safety net would give it back after 6 hours), so it is retried a few times first. If it still fails, the platform owner is told and the error is
 * thrown, so the job runs again: every step of the work is idempotent, and settling twice is harmless.
 */
export async function settleWithRetry(scope: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { await settleScope(scope); return; }
    catch (e) {
      if (i >= 2) { void alertAdmin('worker', `Could not settle the charges of finished work (${scope.slice(0, 40)})`, String((e as Error)?.message ?? e), { key: scope, cooldownS: 3600 }); throw e; }
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
}
