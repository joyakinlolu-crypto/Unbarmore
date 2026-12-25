import type { Lead } from './types.js';

/**
 * Which first question a lead was sent decides what "1", "2" and "3" mean. Three versions, by the day the lead was first messaged:
 *   old     before OUTREACH_QUESTION_FROM (default 2026-12-16): two options, profit / customers who owe
 *   three   from then: the daily troubles (shops: alert, prices, debts; order-based work: balance, asked, receipt)
 *   clarity from OUTREACH_CLARITY_FROM (default 2026-12-26): "cannot tell what you actually made" first, then one trouble, then debts/balance
 * A lead not messaged yet gets the version that is current now. Pure (dates passed in for tests).
 */
export type QuestionVersion = 'old' | 'three' | 'clarity';
const dayIso = (raw: string | undefined, fallback: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test((raw ?? '').trim()) ? `${raw!.trim()}T00:00:00+01:00` : `${fallback}T00:00:00+01:00`).toISOString();
export const questionFromIso = (e: Record<string, string | undefined> = process.env): string => dayIso(e.OUTREACH_QUESTION_FROM, '2026-12-16');
export const clarityFromIso = (e: Record<string, string | undefined> = process.env): string => dayIso(e.OUTREACH_CLARITY_FROM, '2026-12-26');
export function questionVersion(lead: Pick<Lead, 'sequence_step' | 'last_contacted_at'>, from: string = questionFromIso(), clarityFrom: string = clarityFromIso(), now: number = Date.now()): QuestionVersion {
  const contacted = (lead.sequence_step ?? 0) >= 1 && !!lead.last_contacted_at;
  if (!contacted) return new Date(now).toISOString() >= clarityFrom ? 'clarity' : 'three';
  if (lead.last_contacted_at! < from) return 'old';
  return lead.last_contacted_at! < clarityFrom ? 'three' : 'clarity';
}
