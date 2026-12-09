import { consumeQuota, refundQuota, refundUnlessLedgered, type Actor } from '../db/supabase.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { readCustomers } from '../lib/customerSheet.js';
import { readProducts } from '../lib/productSheet.js';
import { catalogueReviewOn } from '../lib/catalogueFlag.js';
import { track } from '../lib/catalogueStats.js';
import { photoToTable } from '../lib/listPhoto.js';
import { readListPhoto } from '../services/geminiBrain.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { proposeCatalogueReview, type ReviewKV } from './catalogueImport.js';
import { proposeImport, proposeProductImport } from './records.js';

/** After IMPORT PHOTO (or a photo captioned "my customers"), the next photos are lists, not product shots. Short on purpose: product photos for a video must not be swallowed. */
export const AWAIT_LIST_KEY = (phone: string) => `awaitlist:${phone}`;
export const AWAIT_LIST_TTL_S = 3 * 60;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const listPhotoAskReply = (phone: string, businessId = ''): Reply => reply(phone).text('📸 *Send me a clear photo of your list.*', 'It can be your customers (names, and phone numbers if you have them) or your products (name, price, cost, stock).',
  catalogueReviewOn(businessId)
    ? 'Tips: good light, the page flat, one page per photo (up to 40 lines). I show you every line I read. Nothing is saved until you tap Save, and products you already have keep their stock.'
    : 'Tips: good light, the page flat, one page per photo. I show you what I read and nothing is saved until you tap Confirm.');

const FILE_INSTEAD = 'You can also send the same list as an Excel or CSV file.';

/** A photo of a list, read into the same preview-and-confirm the file import uses. Owner only. Uses one photo-reading from the plan's allowance; given back if nothing usable came out. */
export async function importPhotoReply(actor: Actor, kv: ReviewKV, image: { data: Buffer; mimeType: string }): Promise<Reply> {
  if (!can(actor, 'record_clients')) return ownerOnlyReply(actor, 'record_clients');
  if (image.data.length > MAX_PHOTO_BYTES) return reply(actor.phone).text('That photo is too big for me.', 'Send it as a normal photo (not a file), or take it again.');
  if (!(await consumeQuota(actor.business, 'ocr_scans_used_this_month'))) {
    return reply(actor.phone).text(actor.business.subscription_tier === 'free_limited'
      ? `Reading photos is on paid plans. ${FILE_INSTEAD} That is free.`
      : `You have used your photo readings for this period. ${FILE_INSTEAD} That does not use any.`);
  }
  const giveBack = () => refundUnlessLedgered(() => refundQuota(actor.business.id, 'ocr_scans_used_this_month')).catch(() => undefined);
  let read;
  try { read = await readListPhoto(image); }
  catch { await giveBack(); await track(kv, 'read_failed', actor.business.id); return reply(actor.phone).text('I could not read that photo just now. Please try again in a minute.', FILE_INSTEAD); }

  const { kind, table, sawAmounts } = photoToTable(read);
  const note = { file: 'your photo', verify: true };
  if (kind === 'products') {
    if (!can(actor, 'set_products')) { await giveBack(); return ownerOnlyReply(actor, 'set_products'); }
    if (catalogueReviewOn(actor.business.id)) {
      const review = await proposeCatalogueReview(actor, kv, read);   // line-by-line review: nothing is saved, and no existing product is changed, until the owner says so
      if (!review) { await giveBack(); await track(kv, 'nothing_found', actor.business.id); return reply(actor.phone).text('I could not find product names in that photo.', 'Take it again in good light with the whole page in view.'); }
      return review;
    }
    const p = readProducts(table);                                    // not in the test group yet: the photo import works exactly as before
    if (!p.items.length) { await giveBack(); return reply(actor.phone).text('I could not find product names in that photo.', 'Take it again in good light with the whole page in view.'); }
    return proposeProductImport(actor, kv, p.items, { ...note, rows: p.rows, noName: p.noName, unreadable: p.unreadable, costAbovePrice: p.costAbovePrice });
  }
  if (kind === 'customers') {
    const c = readCustomers(table);
    if (!c.items.length) { await giveBack(); return reply(actor.phone).text('I could not find customer names in that photo.', 'Take it again in good light with the whole page in view.'); }
    const extra = sawAmounts
      ? [`I also saw an amount next to ${sawAmounts} name${sawAmounts === 1 ? '' : 's'}. I do not save debts from a photo, because a debt needs a real sale behind it. To record who owes you, type it: _Femi owes me 14k, Kalu 28k_.`]
      : [];
    return proposeImport(actor, kv, c.items, { ...note, rows: c.rows, noName: c.noName, badPhone: c.badPhone, extra });
  }
  await giveBack();
  return reply(actor.phone).text('That does not look like a list of customers or products.', 'Send a photo of the notebook page itself. For a product video, send 2 to 5 product photos together.');
}
