import { reply, type Reply } from '../services/whatsapp.js';
import { videoQueue } from '../lib/queues.js';
import { renderTimes, summarize } from '../lib/videoLane.js';

/** Team command VIDEO SPEED: how long renders really take, and how long the line is right now. */
export async function videoSpeedReply(phone: string): Promise<Reply> {
  const s = summarize(await renderTimes());
  const c = await videoQueue.getJobCounts('active', 'waiting', 'prioritized').catch(() => ({} as Record<string, number>));
  const waiting = (c.waiting ?? 0) + (c.prioritized ?? 0);
  const conc = Math.max(1, Number(process.env.VIDEO_CONCURRENCY) || 1);
  const m = (sec: number) => (sec >= 90 ? `${(sec / 60).toFixed(1)} min` : `${sec}s`);
  return reply(phone).text(
    '🎬 *Video speed*',
    s ? `Last ${s.n} renders: average *${m(s.avg)}*, slowest 1 in 10 took ${m(s.p90)}, longest ${m(s.max)}.` : 'No renders recorded yet (it starts counting from the next video made).',
    `Right now: ${c.active ?? 0} being made, ${waiting} waiting. Renders at once: ${conc}.`,
    s && s.avg > 0 ? `One server clears about ${Math.floor((3600 / s.avg) * conc)} videos an hour.` : null,
    '(Paying customers go first; free trials wait behind them.)',
  );
}
