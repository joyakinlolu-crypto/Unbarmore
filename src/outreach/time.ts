const DAY = 86_400_000;

/** Midnight at the start of the (Nigerian) day `days` days after `from`, as an instant: follow-ups are due on a DAY, in the morning drop, not at a clock time. */
export const dueMorning = (from: Date, days: number): string => { const w = new Date(from.getTime() + 3_600_000 + days * DAY); return new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()) - 3_600_000).toISOString(); };
