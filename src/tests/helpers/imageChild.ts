/**
 * A real worker PROCESS for photo-batch kill tests: the production `processImageJob` as a BullMQ worker, plus a hook that FREEZES the process right
 * after a chosen network call completed (HANG_AFTER) and tells the parent, so the parent can SIGKILL it at exactly that moment:
 *   media                    → right after a photo's download was requested (the batch is in flight, nothing is done yet)
 *   rpc:consume_quota_op     → right after a charge was made in the database
 *   send                     → right after a WhatsApp message was sent (the work is done, the batch is not yet released)
 */
import { Worker } from 'bullmq';
import { QUEUE, redisConnection } from '../../lib/queues.js';
import { processImageJob } from '../../workers/messageWorker.js';

const after = process.env.HANG_AFTER ?? '';
const realFetch = globalThis.fetch;
let hung = false;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await realFetch(input, init);
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  const hit = (after === 'media' && /^https?:\/\/[^/]+\/[A-Za-z0-9_-]+$/.test(url) && !url.includes('/rest/'))
    || (after.startsWith('rpc:') && url.includes(`/rpc/${after.slice(4)}`))
    || (after === 'send' && /\/messages$/.test(url) && !String(init?.body ?? '').includes('"status":"read"'));
  if (hit && !hung) { hung = true; process.send?.({ e: 'hanging', after }); return new Promise<Response>(() => undefined); }
  return res;
}) as typeof fetch;

new Worker(QUEUE.imageBatch, processImageJob, { connection: redisConnection, lockDuration: 1000, stalledInterval: 500 });
process.send?.({ e: 'ready' });
