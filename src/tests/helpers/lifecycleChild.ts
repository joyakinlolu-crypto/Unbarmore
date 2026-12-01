/**
 * A real worker PROCESS for money kill-tests: the production `processInbound` as a BullMQ worker, plus a hook that FREEZES the process right after a
 * chosen network call completed (HANG_AFTER) and tells the parent, so the parent can SIGKILL it at exactly that moment:
 *   rpc:consume_quota_op  → right after a charge was made in the database
 *   send                  → right after a WhatsApp message was sent
 */
import { Worker } from 'bullmq';
import { QUEUE, redisConnection } from '../../lib/queues.js';
import { processInbound, type InboundJobData } from '../../workers/messageWorker.js';

const after = process.env.HANG_AFTER ?? '';
const realFetch = globalThis.fetch;
let hung = false;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await realFetch(input, init);
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  const hit = (after.startsWith('rpc:') && url.includes(`/rpc/${after.slice(4)}`)) || (after === 'send' && /\/messages$/.test(url) && !String(init?.body ?? '').includes('"status":"read"'));
  if (hit && !hung) { hung = true; process.send?.({ e: 'hanging', after }); return new Promise<Response>(() => undefined); }
  return res;
}) as typeof fetch;

new Worker<InboundJobData>(QUEUE.inbound, processInbound, { connection: redisConnection, lockDuration: 1000, stalledInterval: 500 });
process.send?.({ e: 'ready' });
