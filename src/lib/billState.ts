import { addPeriod, daysBetween, REMINDER_DAYS, windowDays, type Frequency } from './billSchedule.js';

/**
 * MY BILLS part 2/3: where a bill really stands, computed from the payments linked to it. Pure; no database.
 * Nothing is "stored as paid": a period is resolved only while confirmed payments (or an owner's skip/close) say so, so undoing a payment reopens it by itself.
 */
export interface Occ { due: string; expected: number; skipped: boolean; closed: boolean; paid: number; /** latest confirmed payment, ISO time */ paidAt: string | null }
export interface BillLike { id?: string; name?: string; expected_amount_ngn: number; amount_is_estimate?: boolean; frequency: Frequency; next_due_date: string; anchor_day: number; ends_on: string | null; tracking_from?: string | null }

const EPS = 0.005;
/** Paid in full, skipped, or closed by the owner after at least one payment. */
export const isResolved = (o: Occ | undefined): boolean => !!o && (o.skipped || o.paid >= o.expected - EPS || (o.closed && o.paid > 0));
export const owed = (b: BillLike, o: Occ | undefined): number => Math.max(0, Math.round(((o?.expected ?? b.expected_amount_ngn) - (o?.paid ?? 0)) * 100) / 100);

/** The first period that is not resolved, starting from the bill's stored date. Null once the lease/contract has ended. */
export function effectiveDue<O extends Occ>(b: BillLike, occs: ReadonlyMap<string, O>): { due: string; occ: O | undefined } | null {
  let d = b.next_due_date;
  for (let i = 0; i < 500; i++) {
    if (b.ends_on && daysBetween(b.ends_on, d) > 0) return null;
    const o = occs.get(d);
    if (!isResolved(o)) return { due: d, occ: o };
    d = addPeriod(d, b.frequency, b.anchor_day);
  }
  return null;
}

/** Resolved and settled long enough that Undo can no longer reopen it (more than 10 minutes since the last payment, or skipped): safe to move the stored date past it. */
export function isSettled(o: Occ | undefined, nowMs: number): boolean {
  if (!isResolved(o)) return false;
  if (o!.skipped) return true;
  return !!o!.paidAt && nowMs - Date.parse(o!.paidAt) > 10 * 60_000;
}

/**
 * Which reminder this bill is in today, or null for none. A stage is sent ONCE, on the first morning the owner is reachable inside it, so a quiet day never
 * loses a reminder: yearly 60/30/7/0 days before, then daily for a week once late, then weekly, and never after 28 days late.
 */
export function reminderStage(freq: Frequency, daysUntil: number): string | null {
  if (daysUntil < 0) {
    const late = -daysUntil;
    if (late > 28) return null;
    return late <= 7 || late % 7 === 0 ? `late${late}` : null;
  }
  const marks = REMINDER_DAYS[freq].filter((t) => t >= daysUntil);
  if (daysUntil > windowDays(freq) || !marks.length) return null;
  return `before${Math.min(...marks)}`;
}

/** Due dates inside [fromDay, toDay) that were due by `today`, belong to the tracked time of the bill, and are not recorded as paid. */
export function unrecordedInPeriod(b: BillLike, occs: ReadonlyMap<string, Occ>, fromDay: string, toDay: string, today: string): { due: string; expected: number; paid: number }[] {
  const out: { due: string; expected: number; paid: number }[] = [];
  let d = b.next_due_date;
  for (let i = 0; i < 500; i++) {
    if (daysBetween(d, toDay) <= 0 || daysBetween(d, today) < 0) break;       // past the period, or not due yet
    if (b.ends_on && daysBetween(b.ends_on, d) > 0) break;
    const o = occs.get(d);
    if (daysBetween(fromDay, d) >= 0 && (!b.tracking_from || daysBetween(b.tracking_from, d) >= 0) && !isResolved(o)) out.push({ due: d, expected: o?.expected ?? b.expected_amount_ngn, paid: o?.paid ?? 0 });
    d = addPeriod(d, b.frequency, b.anchor_day);
  }
  return out;
}

/** "put aside about ₦50,000 a month": how much to save each month for a bill that comes once a quarter, half-year or year. Null for monthly and weekly bills. */
export function setAsidePerMonth(expected: number, freq: Frequency): number | null {
  const months = { quarterly: 3, half_yearly: 6, yearly: 12 }[freq as 'quarterly' | 'half_yearly' | 'yearly'];
  return months ? Math.ceil(expected / months / 1000) * 1000 : null;
}
