import { Queue, type ConnectionOptions } from 'bullmq';
import { env } from '../config/env.js';

const url = new URL(env.REDIS_URL);
export const redisConnection: ConnectionOptions = {
  host: url.hostname,
  port: Number(url.port || 6379),
  username: url.username || undefined,
  password: url.password ? decodeURIComponent(url.password) : undefined,
  tls: url.protocol === 'rediss:' ? {} : undefined,
  maxRetriesPerRequest: null, // required by BullMQ workers
};

/** Production leaves QUEUE_NAMESPACE unset (names unchanged). Test files that start real workers each set their own, so two files never steal each other's jobs. */
const NS = process.env.QUEUE_NAMESPACE ? `${process.env.QUEUE_NAMESPACE}-` : '';
export const QUEUE = {
  inbound: `${NS}inbound-messages`,
  imageBatch: `${NS}image-batches`,
  video: `${NS}video-render`,
  cron: `${NS}cron`,
} as const;

const defaults = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 86400 },
};

export const inboundQueue = new Queue(QUEUE.inbound, { connection: redisConnection, defaultJobOptions: defaults });
export const imageBatchQueue = new Queue(QUEUE.imageBatch, { connection: redisConnection, defaultJobOptions: defaults });
export const videoQueue = new Queue(QUEUE.video, {
  connection: redisConnection,
  defaultJobOptions: { ...defaults, attempts: 2, backoff: { type: 'fixed', delay: 15000 } },
});
export const cronQueue = new Queue(QUEUE.cron, { connection: redisConnection, defaultJobOptions: { ...defaults, attempts: 1 } });

export interface VideoJob {
  videoId: string;
  businessId: string;
  phone: string;
  /** A free remake of a video that was already made and paid for (the owner fixed its name). Nothing is charged, and if it cannot be made the first video stays valid. */
  redo?: boolean;
  /** A few words the owner said about the product when fixing it; the script may use them and nothing else. */
  about?: string | null;
  /** The owner said the cleaned photos look wrong: remake it from their ORIGINAL photos, with no AI changes to the product. Free (counts as one of the two free fixes). */
  realPhotos?: boolean;
}
