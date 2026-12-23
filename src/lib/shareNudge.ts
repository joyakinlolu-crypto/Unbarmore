/**
 * The one gentle invitation to bring another shop, at the moment it makes sense: the owner has just been paid money that was owed to them.
 * It is a line inside the reply they were already getting (never a message of its own), at most once a calendar month, never in a shop's first week,
 * never on the same reply as the plan upgrade line, and never for a shop that said REMINDERS OFF. Pure rules here; the reply code applies them.
 */
import { watDateKey } from './money.js';

export const SHARE_NUDGE_MIN_AGE_DAYS = 7;

export const shareNudgeLine = (): string =>
  '🤝 Glad that money came in. Know another shop owner who struggles to collect what customers owe? Send *SHARE* for a message to post on your status. When they subscribe, you earn cash.';

/** One invitation per calendar month (Lagos time): the claim is made on this key. */
export const shareNudgeKey = (now: Date = new Date()): string => watDateKey(now).slice(0, 7);

export function shareNudgeDue(a: { ageDays: number; upsellShownNow: boolean }): boolean {
  return a.ageDays >= SHARE_NUDGE_MIN_AGE_DAYS && !a.upsellShownNow;
}
