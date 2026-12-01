/**
 * The unit of work a charge belongs to (an inbound message, a photo batch). Opened by the code that runs the work, read by the charge functions.
 *
 * Every charge made while a scope is open gets a deterministic key: `<scope>:<kind>:<n>` (n counts charges of that kind within this run).
 * A retry of the same work replays the same charges in the same order, so it gets the same keys, and the ledger recognises them as
 * "already charged" instead of charging again. The scope is settled when the work succeeds and refunded when it fails permanently.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Store { scope: string; seq: Map<string, number>; ledgered: boolean; final: () => boolean; touched: Set<string> }
const als = new AsyncLocalStorage<Store>();

export interface OpRef { op: string; scope: string }

export function withOpScope<T>(scope: string, fn: () => Promise<T>, opts: { final?: () => boolean } = {}): Promise<T> {
  return runInScope(scope, fn, opts).then((r) => r.value);
}
/**
 * Like withOpScope, but also returns which operations THIS run actually used (charged or reused). The settlement keeps exactly those: a charge an
 * EARLIER attempt made for something this finishing run did not need was never delivered, so it is not settled (it is given back).
 */
export async function runInScope<T>(scope: string, fn: () => Promise<T>, opts: { final?: () => boolean } = {}): Promise<{ value: T; touched: string[] }> {
  const store: Store = { scope, seq: new Map(), ledgered: false, final: opts.final ?? (() => false), touched: new Set() };
  const value = await als.run(store, fn);
  return { value, touched: [...store.touched] };
}
/** Records that this run used (charged or reused) the operation. */
export const touchOp = (op: string): void => { als.getStore()?.touched.add(op); };
export const currentOpScope = (): string | null => als.getStore()?.scope ?? null;

/** The key for the next charge of this kind in the current scope, or null when no scope is open (an unscoped charge keeps the older behaviour). */
export function nextOpRef(kind: string): OpRef | null {
  const s = als.getStore(); if (!s) return null;
  const n = (s.seq.get(kind) ?? 0) + 1; s.seq.set(kind, n);
  return { op: `${s.scope}:${kind}:${n}`, scope: s.scope };
}
/** A key chosen by the caller because the operation has its own identity (a batch id, a video id); it still settles/refunds with the current scope. */
export function namedOpRef(name: string): OpRef | null {
  const s = als.getStore(); return s ? { op: name, scope: s.scope } : null;
}
export const markLedgered = (): void => { const s = als.getStore(); if (s) s.ledgered = true; };
export const chargedViaLedger = (): boolean => als.getStore()?.ledgered === true;
/** True while the job running this work is on its LAST attempt (a failure now is permanent). */
export const onFinalAttempt = (): boolean => als.getStore()?.final() === true;
