/**
 * An honest wait estimate for a video, from how many are ahead of it. Pure.
 * One render takes about `avgMinutes` of the server; `concurrency` renders run at once (VIDEO_CONCURRENCY). So the wait grows with the line and
 * shrinks by itself when the server gets bigger: no code change when you upgrade.
 */
export function estimateMinutes(ahead: number, concurrency = 1, avgMinutes = 2): number {
  const n = Number.isFinite(ahead) ? Math.max(0, Math.floor(ahead)) : 0;
  const c = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 1;
  const avg = Number.isFinite(avgMinutes) && avgMinutes > 0 ? avgMinutes : 2;
  return Math.max(1, Math.ceil((Math.floor(n / c) + 1) * avg));
}

/** The sentence owners read after asking for a video. */
export function etaLine(ahead: number, concurrency = 1, avgMinutes = 2): string {
  const mins = estimateMinutes(ahead, concurrency, avgMinutes);
  if (ahead <= 0) return `It arrives here in about ${mins} minutes. Keep selling! 💪`;
  const when = mins >= 90 ? `about ${Math.round(mins / 60)} hours` : `about ${mins} minutes`;
  return `It is busy right now (${ahead} video${ahead === 1 ? ' is' : 's are'} ahead of yours), so it will arrive in ${when}. Keep selling, I will send it here when it is ready. 💪`;
}
