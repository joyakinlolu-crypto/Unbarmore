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
 * OWNERSHIP (migration 024): the delivery job carries a random `claimToken` (made when it was queued) and the database row stores it, so
 *  - the row's owner is this job's token  →  'mine'  →  carry on (a retry of its own earlier claim: the lost-message case);
 *  - the row's owner is another token     →  'duplicate'  →  drop, even if this job crashed half way through its own claim;
 *  - the row has no owner (made before the migration, or the column is missing)  →  'taken'  →  only the in-job marker can decide:
 *    a marker saved by an EARLIER run means the row is ours; without one it is somebody else's.
 * `hadMarker` is read before this run writes anything, so a duplicate job can never "vouch for itself" within a single run.
 * Attempt numbers and timestamps are deliberately NOT used.
 */
export interface ClaimState { claiming?: boolean; claimed?: boolean; claimToken?: string }
export interface ClaimableJob<D extends ClaimState> {
  data: D;
  updateData(data: D): Promise<void>;
}
export type ClaimOutcome = 'process' | 'duplicate';
/** 'taken' = the row exists but its owner is unknown (made before migration 024, or the column is missing): only the in-job marker can decide. */
export type ClaimResult = 'claimed' | 'mine' | 'duplicate' | 'taken';

export async function claimInbound<D extends ClaimState>(
  job: ClaimableJob<D>,
  messageId: string,
  claim: (messageId: string, token?: string) => Promise<ClaimResult>,
): Promise<ClaimOutcome> {
  if (job.data.claimed) return 'process';

  const hadMarker = job.data.claiming === true;
  if (!hadMarker) await job.updateData({ ...job.data, claiming: true });   // throws → nothing claimed yet → safe to retry

  const result = await claim(messageId, job.data.claimToken);
  if (result === 'duplicate') return 'duplicate';                          // the row is provably another delivery's, marker or not
  if (result === 'taken' && !hadMarker) return 'duplicate';                // owner unknown and this job never claimed anything before

  await job.updateData({ ...job.data, claiming: true, claimed: true });    // throws → the marker is already saved, so the retry recovers
  return 'process';
}
