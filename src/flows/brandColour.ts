import { alertAdmin } from '../lib/alerts.js';
import { recordPrompt } from '../lib/limitHits.js';
import { BRAND_LIST, canUseBrandColour, colourByKey, type BrandCommand } from '../lib/brandColour.js';
import { PRICES_NGN } from '../config/plans.js';
import { ngn } from '../lib/money.js';
import { updateBusiness, type Actor } from '../db/supabase.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * BRAND COLOUR: set your own colour for receipts, invoices and template flyers. Starter and Growth only.
 * The trial and free plan keep the default green (and can still name a colour for one flyer, like "navy"). The saved colour is kept if a shop drops to
 * the free plan, so it comes back on upgrade.
 */
export async function brandColourReply(actor: Actor, cmd: BrandCommand): Promise<Reply> {
  const b = actor.business;
  const r = reply(actor.phone);
  if (!canUseBrandColour(b.subscription_tier)) {
    void recordPrompt(b, 'locked_colour');
    return r.text(
      `🎨 Your own brand colour is on *Starter* (${ngn(PRICES_NGN.starter_5k.monthly)}/month) and *Growth*. Your receipts, invoices and template flyers use it automatically.`,
      'On the trial and the free plan they stay green. You can still name a colour for one flyer, like _flyer Ankara gown 15k navy_.',
    ).button('PLANS', '⭐ See plans');
  }
  if (cmd.kind === 'show') {
    const c = colourByKey(b.brand_color);
    return r.text(c ? `🎨 Your brand colour is *${c.name}*.` : '🎨 You have not chosen a brand colour yet, so your documents use the default green.', `Colours: ${BRAND_LIST}.`, 'Say, for example: _BRAND COLOUR royal blue_. To go back to green: _BRAND COLOUR RESET_.');
  }
  if (cmd.kind === 'unknown') return r.text(`I don't have a colour called _${cmd.said}_. Pick one of these: ${BRAND_LIST}.`, 'Say, for example: _BRAND COLOUR navy_.');
  const key = cmd.kind === 'reset' ? null : cmd.colour.key;
  try {
    await updateBusiness(b.id, { brand_color: key });
  } catch (e) {
    void alertAdmin('system', 'Brand colour could not be saved (is migration 038 applied?)', String((e as Error)?.message ?? e).slice(0, 200), { key: 'brand-038', cooldownS: 86_400 });
    return r.text('🎨 I could not save your brand colour just now. Your documents stay as they are. Please try again a little later.');
  }
  return cmd.kind === 'reset'
    ? r.text('✅ Done. Your receipts, invoices and template flyers are back to the default green.')
    : r.text(`✅ Your brand colour is now *${cmd.colour.name}*. New receipts, invoices and template flyers will use it.`, '_AI-designed flyers and videos keep their own look. Change it any time: BRAND COLOUR navy._');
}
