import { randomUUID } from 'node:crypto';
import type { WaInboundMessage } from '../services/whatsapp.js';

/**
 * The queue job for one DELIVERY of an inbound WhatsApp message. `claimToken` is that delivery's identity for the processed_messages claim
 * (migration 024): fresh for every delivery, then constant across the job's retries and crash recovery (it lives in the job data).
 */
export const deliveryJob = (msg: WaInboundMessage, profileName: string | null) => ({ msg, profileName, claimToken: randomUUID() });
