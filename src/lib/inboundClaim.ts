/**
 * Claiming an inbound WhatsApp message exactly once, without ever losing it.
 *
 * Two things must both hold:
 *  - a GENUINE duplicate (Meta delivered the same message twice, so two different jobs exist) is dropped, and
 *  - a RETRY of the job that already made the claim (it crashed or threw before finishing) is processed, not dropped.
 *
 * The database row in `processed_messages` cannot say who inserted it, so the job itself carries the evidence, in its BullMQ data
 * (which lives in Redis and survives retries and stalled-job recovery):
 *
 *     (nothing)  --1: save `claiming`-->  claiming  --2: DB claim-->  claiming  --3: save `claimed`-->  claimed
 *
 *  1. `claiming: true` is saved BEFORE the database is touched. If saving it fails, no row exists and the retry starts clean.
 *  2. The row is inserted. A crash from here on leaves a row behind, but the job knows it was about to claim.
 *  3. `claimed: true` is saved. From then on a retry skips the database claim entirely.
 *
 * On a run where the claim comes back "already taken":
 *  - this job had `claiming` saved by an EARLIER run  →  the row is its own  →  carry on (this was the lost-message case);
 *  - it did not                                         →  somebody else's row  →  genuine duplicate  →  drop.
 * `hadMarker` is read before this run writes anything, so a duplicate job can never "vouch for itself" within a single run.
 * Attempt numbers are deliberately NOT used: a job that merely waited for the per-phone lock also has a higher attempt count.
 */
export interface ClaimState { claiming?: boolean; claimed?: boolean }
export interface ClaimableJob<D extends ClaimState> {
  data: D;
  updateData(data: D): Promise<void>;
}
export type ClaimOutcome = 'process' | 'duplicate';

export async function claimInbound<D extends ClaimState>(
  job: ClaimableJob<D>,
  messageId: string,
  claim: (messageId: string) => Promise<boolean>,
): Promise<ClaimOutcome> {
  if (job.data.claimed) return 'process';

  const hadMarker = job.data.claiming === true;
  if (!hadMarker) await job.updateData({ ...job.data, claiming: true });   // throws → nothing claimed yet → safe to retry

  const won = await claim(messageId);
  if (!won && !hadMarker) return 'duplicate';

  await job.updateData({ ...job.data, claiming: true, claimed: true });    // throws → the marker is already saved, so the retry recovers
  return 'process';
}
