import { isPaidTierId } from '../config/plans.js';
import { PLANS, type Tier } from '../config/plans.js';

export type Watermark = 'full' | 'subtle' | 'none';

/**
 * The watermark a VIDEO gets. One rule for the renderer and for the message that tells the owner about it:
 *  - a bought test-pack video (credit) is always clean: seeing a video without the mark is what the ₦1,500 pays for;
 *  - Starter and Growth videos are clean (the plan's `watermark` setting still controls the small invitation on receipts, invoices and flyers,
 *    which is how customers of a Starter shop find Unbarmore);
 *  - free / trial / Boost videos follow the plan (big mark), unless the job says none.
 */
export function videoWatermark(row: { credit_funded?: unknown; include_watermark?: unknown }, tier: Tier): Watermark {
  if (row.credit_funded === true) return 'none';
  if (isPaidTierId(tier)) return 'none';
  if (!row.include_watermark) return 'none';
  const w = PLANS[tier].watermark;
  return w === 'none' ? 'subtle' : w;
}
