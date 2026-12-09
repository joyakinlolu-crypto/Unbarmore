import { env } from '../config/env.js';
import { recordLimitHit } from '../lib/limitHits.js';
import { flyerThemeFor } from '../lib/brandColour.js';
import { flyerPostText } from '../lib/flyerPost.js';
import { PLANS, PRICES_NGN } from '../config/plans.js';
import { ngn } from '../lib/money.js';
import { consumeFlyer, consumeVideoCredit, giveBackNow, opRef, refundFlyer, refundUnlessLedgered, refundVideoCredit, signedUrl, uploadFile, type Actor } from '../db/supabase.js';
import { watDateKey } from '../lib/money.js';
import { aiPoster } from '../services/imageStudio.js';
import { fitPoster, posterShopName } from '../services/flyerStudio.js';
import { displayPhone } from '../lib/phone.js';
import { parseVideoCaption } from '../lib/videoCaption.js';
import { PALETTES, renderFlyer, renderLogo } from '../services/flyer.js';
import { reply, type Reply } from '../services/whatsapp.js';
import { initials, loadLogo, saveLogo } from './branding.js';

/** Free, instant, no AI: an "AVAILABLE NOW" picture for WhatsApp Status, from the owner's own product photo. */
export const FLYER_PER_DAY = 10;
export const flyersOn = (): boolean => process.env.FLYERS_ENABLED !== 'false';
/** What we say while flyers are off. Honest, and points to what does work. */
export const FLYERS_OFF = [
  '🖼️ Flyers are switched off for now.',
  'What I *can* make is a sales video: send 2 or 3 product photos with the name and price, like _Ankara gown 15k_.',
  'I can also make a simple *logo* (send *MAKE LOGO*).',
];
export const FLYER_HELP = [
  '🖼️ *Make a free "Available now" picture for your WhatsApp Status.*',
  'Send ONE product photo. You can write the caption like:',
  '_flyer Ankara gown 15k_',
  'Or just send the photo with the word *flyer* and I will ask for the name and price.',
  'Want a fully designed AI poster instead? Add *AI*: _AI flyer Ankara gown 15k_ (uses 1 video credit).',
  'Add *SALE*, *NEW* or *RESTOCK* for the headline, and *NAVY* or *WINE* for a colour.',
  'I add your business name, the price and your WhatsApp number. Takes a few seconds, costs nothing.',
];

/** "flyer Ankara gown 15k", "FLYER: gele 5,000" → the part after the word. null = this caption is not a flyer request. */
const FLYER_WORD = /\b(?:flyers?|poster|posters)\b/i;
/** Polite filler people put around the word: "can you make me a flyer for ...". Removed so only the product and price are left. */
const FILLER = /^(?:(?:can|could|would) you|please|pls|kindly|make|create|design|do|me|a|an|my|the|i (?:want|need|would like)|want|need|for|of|to|new|free|status|picture|pic)\b[\s:,-]*/i;
const stripFiller = (s: string) => { let t = s.trim(), prev = ''; while (t !== prev) { prev = t; t = t.replace(FILLER, '').trim(); } return t; };

/**
 * The product and price from a flyer request. Works for "flyer Ankara gown 15k", "FLYER: gele 5,000", "make a flyer for Oyin Ado 7k",
 * "Oyin Ado 7k flyer", and for a bare "Oyin Ado 7k" (the reply to "what is the name and price?"). null = no name or no price yet.
 */
export function flyerCaption(caption: string): { name: string; price: number } | null {
  const text = caption.trim();
  const m = FLYER_WORD.exec(text);
  const candidates = m
    ? [stripFiller(text.slice(m.index + m[0].length)), stripFiller(text.slice(0, m.index))]   // after the word first, then before it
    : [stripFiller(text)];
  for (const c of candidates) {
    if (!c) continue;
    const d = parseVideoCaption(c);
    if (d) return { name: d.name, price: d.price };
  }
  return null;
}
/** A photo caption that asks for a flyer, in any wording ("Make flyer", "flyer for gele 5k", "gele 5k poster"). */
const REQUEST_START = /^(?:(?:can|could|would) you|please|pls|kindly|make|create|design|do|i (?:want|need|would like)|need|want|flyers?\b|posters?\b)/i;
/** Asking for a flyer: the word leads the message, follows a request ("make a flyer…"), or ends it ("gele 5k flyer"). A passing mention ("my flyer is nice") is not a request. */
const asksForFlyer = (t: string) => FLYER_WORD.test(t) && (REQUEST_START.test(t.trim()) || /\b(?:flyers?|posters?)\s*[.!]?$/i.test(t.trim()) || wantsAiPoster(t));
export const isFlyerCaption = (caption: string) => caption.trim().length <= 120 && asksForFlyer(caption);

/** Plain TEXT that asks for a flyer with no photo ("Can you make a flyer", "I need a poster"): answer with how to, not with a video. */
export const wantsFlyerHelp = (text: string) => {
  const t = text.trim();
  return t.length <= 80 && FLYER_WORD.test(t) && REQUEST_START.test(t);
};

const monthKey = () => watDateKey().slice(0, 7);

/** "AI flyer", "premium poster", "flyer ai": the full-bleed AI poster instead of a template. */
// "AI" next to the word (either side), or "premium / designer / pro" BEFORE it ("premium flyer"). "flyer Premium palm oil 4k" is a product called Premium palm oil, not a request.
export const wantsAiPoster = (caption: string) => /\b(?:ai|premium|designer|pro)\s+(?:flyers?|posters?)\b|\b(?:flyers?|posters?)\s+ai\b/i.test(caption);
/** Remove the AI words so the rest parses as product and price. */
// Only the AI words NEXT TO the flyer word go; the same words inside a product name ("Premium palm oil", "Pro Plus soap") stay.
export const stripAiWord = (caption: string) => caption.replace(/\b(?:ai|premium|designer|pro)\s+(flyers?|posters?)\b/gi, '$1').replace(/\b(flyers?|posters?)\s+ai\b/gi, '$1').replace(/\s+/g, ' ').trim();

/** Did the owner name a colour? If not, the poster picks one that suits the photo. */
export const colourNamed = (text: string) => /\b(green|navy|wine)\b/i.test(text);

export async function flyerReply(actor: Actor, photo: Buffer, caption: string, palette = 0, tag?: string, autoTheme = false): Promise<Reply> {
  const parsed = flyerCaption(caption);
  if (!parsed) {
    return reply(actor.phone).text('I need the product name and price in the caption, like: _flyer Ankara gown 15k_');
  }
  // Monthly allowance per shop (migration 018). Counted before drawing, given back if drawing fails.
  const cap = PLANS[actor.business.subscription_tier].flyers;
  if (!(await consumeFlyer(actor.business, cap, monthKey()))) {
    void recordLimitHit(actor.business, 'flyers');   // measurement only
    return reply(actor.phone).text(`🖼️ You have used your ${cap} free flyers.`, `Starter (${ngn(PRICES_NGN.starter_5k.monthly)}/month) gives you unlimited flyers, unlimited sales and debt logging, and ${PLANS.starter_5k.videos_used_this_month} sales videos. Growth (${ngn(PRICES_NGN.growth_15k.monthly)}/month) adds staff numbers and ${PLANS.growth_15k.videos_used_this_month} videos with no watermark.`).button('PLANS', '⭐ Upgrade now');
  }
  let path: string;
  try {
    const png = await renderFlyer({
      photo, businessName: actor.business.name, product: parsed.name, priceNgn: parsed.price,
      contact: displayPhone(actor.business.sales_phone ?? actor.business.owner_phone), logo: await loadLogo(actor.business),
      footer: PLANS[actor.business.subscription_tier].watermark !== 'none', palette, tag,
      // A colour the owner NAMED for this flyer ("navy") wins. Otherwise their saved brand colour (Starter and Growth). Otherwise the colour that suits the photo.
      brand: autoTheme ? flyerThemeFor(actor.business) : null,
      autoTheme,
    });
    // INTERIM (replaced by the usage ledger): the upload is part of "making the flyer": if it fails the allowance must come back too.
    path = await uploadFile('cleaned-images', `${actor.business.id}/flyers/${Date.now()}.png`, png, 'image/png');
  } catch (e) { await refundUnlessLedgered(() => refundFlyer(actor.business.id, monthKey())); throw e; }
  // MESSAGE 1: the flyer, with the words to post as its own caption (forwarding or posting it carries them). MESSAGE 2: what to do next.
  const footer = PLANS[actor.business.subscription_tier].watermark !== 'none';
  return reply(actor.phone)
    .image(await signedUrl('cleaned-images', path))
    .text(flyerPostText({ name: parsed.name, priceNgn: parsed.price, tag, shopPhone: displayPhone(actor.business.sales_phone ?? actor.business.owner_phone), shopName: actor.business.name, promo: footer && actor.business.referral_code ? { botNumber: env.WHATSAPP_DISPLAY_NUMBER, referralCode: String(actor.business.referral_code) } : null }))
    .followUp(reply(actor.phone).text(`🖼️ *${parsed.name}* is ready. Post it on your WhatsApp Status now. The words above go with it: hold the caption to copy them.`, 'Other looks: add *SALE* (flash sale), *NEW* (new arrival) or *RESTOCK*, and *GREEN*, *NAVY* or *WINE* to choose the colour (I pick one that suits your photo if you do not), e.g. _flyer gele 5k sale navy_.',
      'Want a fully designed AI poster? Send the photo with _AI flyer ' + parsed.name + ' ' + (parsed.price / 1000 >= 1 && parsed.price % 1000 === 0 ? parsed.price / 1000 + 'k' : parsed.price) + '_ (uses 1 video credit).'));
}

/**
 * The full-bleed AI poster: the image model draws the WHOLE poster with the name, price and WhatsApp number inside, and it is sent as drawn
 * (no frame around it). Costs one image call, so it spends 1 video credit (bought credits; see BUY VIDEOS). A failed draw gives the credit back.
 */
export async function aiPosterReply(actor: Actor, photo: { data: Buffer; mimeType: string }, caption: string): Promise<Reply> {
  const parsed = flyerCaption(stripAiWord(caption));
  if (!parsed) return reply(actor.phone).text('I need the product name and price, like: _AI flyer Oyin Ado 7k_');
  const creditRef = opRef('vc');
  if (!(await consumeVideoCredit(actor.business.id, creditRef))) {
    void recordLimitHit(actor.business, 'ai_poster_credit');   // measurement only
    return reply(actor.phone).text('🎨 An AI poster is fully designed for you, and it uses *1 video credit*. A pack of 3 credits is ₦1,500.', 'Send *BUY VIDEOS* to get credits, then send this photo again. Or ask for the free template flyer: _flyer ' + parsed.name + ' ' + parsed.price + '_').button('BUYV3', 'Buy 3 credits');
  }
  // The credit is taken above. A failure after that point (not only "the AI returned nothing") must give it back exactly once, because a failed
  // photo batch is now retried and a retry takes the credit again.
  let given = false;
  const giveBack = async () => { if (!given) { given = true; await giveBackNow(creditRef, () => refundVideoCredit(actor.business.id)); } };
  try {
    const made = await aiPoster({ photo, shop: posterShopName(actor.business.name), product: parsed.name, priceNgn: parsed.price, contact: displayPhone(actor.business.sales_phone ?? actor.business.owner_phone) });
    if (!made) {
      await giveBack();
      return reply(actor.phone).text('😕 The AI could not draw that poster this time, and I have given your credit back.', 'Try again in a minute, or ask for the free template flyer: _flyer ' + parsed.name + ' ' + parsed.price + '_');
    }
    const png = await fitPoster(made.data);
    const path = await uploadFile('cleaned-images', `${actor.business.id}/flyers/ai-${Date.now()}.png`, png, 'image/png');
    // MESSAGE 1: the poster with the words to post as its caption. MESSAGE 2: check it, then post.
    return reply(actor.phone).image(await signedUrl('cleaned-images', path))
      .text(flyerPostText({ name: parsed.name, priceNgn: parsed.price, shopPhone: displayPhone(actor.business.sales_phone ?? actor.business.owner_phone), shopName: actor.business.name }))
      .followUp(reply(actor.phone).text(`🎨 Your AI poster for *${parsed.name}* is ready. Check the spelling and the price before you post it. The words above go with it: hold the caption to copy them.`));
  } catch (err) {
    // A thrown failure is retried: with the ledger the retry reuses this charge (and a permanent failure refunds it); without it, give it back now.
    await refundUnlessLedgered(giveBack).catch(() => undefined);
    throw err;
  }
}

/** NAVY / WINE at the end of the caption picks another colour. */
export function pickPalette(caption: string): { caption: string; palette: number } {
  const m = caption.match(/\b(green|navy|wine)\b\s*$/i);
  if (!m) return { caption, palette: 0 };
  const k = m[1]!.toLowerCase();
  return { caption: caption.slice(0, m.index).trim(), palette: k === 'navy' ? 1 : k === 'wine' ? 2 : 0 };
}

/** SALE / NEW / RESTOCK at the end of the caption changes the headline tag. */
export const TAGS: Record<string, string> = { sale: 'SALE', new: 'NEW ARRIVAL', restock: 'BACK IN STOCK' };
export function pickTag(caption: string): { caption: string; tag: string | undefined } {
  const m = caption.match(/\b(sale|new|restock)\b\s*$/i);
  if (!m) return { caption, tag: undefined };
  return { caption: caption.slice(0, m.index).trim(), tag: TAGS[m[1]!.toLowerCase()] };
}

/** "flyer gele 5k sale navy", "flyer gele 5k navy sale": colour and tag may come in either order. */
export function parseFlyerOptions(caption: string): { caption: string; palette: number; tag: string | undefined } {
  let c = caption, palette = 0, tag: string | undefined;
  for (let i = 0; i < 2; i++) {
    const p = pickPalette(c); if (p.caption !== c) { palette = p.palette; c = p.caption; continue; }
    const t = pickTag(c); if (t.caption !== c) { tag = t.tag; c = t.caption; continue; }
    break;
  }
  return { caption: c, palette, tag };
}

// ───────────── Logo maker ─────────────

export function logoColourPicker(phone: string, batchId: string | null): Reply {
  const b = batchId ?? '-';
  const r = reply(phone).text('✨ *Let\'s make your logo.* Pick a colour:');
  PALETTES.forEach((p, i) => r.button(`LOGOC:${i}:${b}`, p.name));
  return r;
}

/** Draws an initials logo, saves it as the owner's logo (receipts + invoices), and sends it back so it can become the WhatsApp profile picture. */
export async function makeLogoReply(actor: Actor, paletteIdx: number): Promise<Reply> {
  const png = await renderLogo(initials(actor.business.name), paletteIdx);
  await saveLogo(actor, png, { generated: true });
  const path = actor.business.logo_url!;
  return reply(actor.phone)
    .image(await signedUrl('cleaned-images', path))
    .text('✅ *Your logo is ready* and it now appears on your receipts and invoices.', 'Tip: save this picture and set it as your WhatsApp business profile photo.', '*Have your own logo?* Tap below, or send the photo with the word *logo* as its caption, any time.')
    .button('LOGO:ask:-', '📷 Use my own logo')
    .button('LOGO:keep:-', '👍 Keep this one');
}

