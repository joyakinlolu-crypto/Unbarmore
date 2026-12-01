/**
 * Why did a job fail for good? The answer decides whether its charges may be given back.
 *   not_completed : the work THREW. It did not complete, so what it charged is given back.
 *   ambiguous     : BullMQ gave up on it because its worker kept dying ("job stalled more than allowable limit"). The process may have died before OR AFTER
 *                   the customer was served: nobody can tell, so the charge stays and an administrator reconciles it. Never guess in the customer's disfavour
 *                   or ours.
 *   settlement    : the work finished and only recording it failed (see ledgerActions.ts). The customer was served: never refunded.
 */
export type FailureKind = 'not_completed' | 'ambiguous' | 'settlement';

export class SettlementUnavailableError extends Error {
  constructor(scope: string, cause: unknown) { super(`could not settle or queue the settlement of ${scope}: ${String((cause as Error)?.message ?? cause)}`); this.name = 'SettlementUnavailableError'; }
}

export function classifyFailure(err: unknown): FailureKind {
  const e = err as { name?: string; message?: string } | null;
  if (e?.name === 'SettlementUnavailableError') return 'settlement';
  if (e?.name === 'UnrecoverableError' || /stalled more than allowable limit/i.test(String(e?.message ?? ''))) return 'ambiguous';
  return 'not_completed';
}
