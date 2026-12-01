/**
 * A real worker PROCESS for kill tests. It runs the production `processInbound` as a BullMQ worker. The parent kills it with SIGKILL while the
 * job is mid-flight; at HANG_AT it stops forever (as a process that is about to be killed would), after telling the parent where it is.
 *   HANG_AT=claimed   → freezes when the job tries to save `claimed: true` (the database row already exists)
 *   HANG_AT=handle    → freezes after the claim is fully saved, before any reply (set by the first updateData call that carries `claimed`)
 * Environment: SUPABASE_URL / WHATSAPP_GRAPH_BASE point at the parent's fake API; QUEUE_NAMESPACE and REDIS_URL select the queue.
 */
import { Worker } from 'bullmq';
import { QUEUE, redisConnection } from '../../lib/queues.js';
import { processInbound, type InboundJobData } from '../../workers/messageWorker.js';

const hangAt = process.env.HANG_AT ?? '';
new Worker<InboundJobData>(QUEUE.inbound, async (job, token) => {
  const real = job.updateData.bind(job);
  job.updateData = (async (d: InboundJobData) => {
    if (hangAt === 'claimed' && d.claimed) { process.send?.({ e: 'hanging', at: hangAt }); return new Promise<void>(() => undefined); }
    return real(d);
  }) as never;
  return processInbound(job, token);
}, { connection: redisConnection, lockDuration: 1000, stalledInterval: 500 });
process.send?.({ e: 'ready' });
