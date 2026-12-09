/**
 * The last photo someone sent with no words on it, kept for a few minutes. WhatsApp often delivers "the photo" and "make a flyer with this" as TWO messages;
 * without this the second message has nothing to work with. We keep only WhatsApp's media id (a few bytes, nothing is stored): the picture is downloaded
 * again only if the person then asks for a flyer. Photos the bot judged to be a bank alert or a supplier receipt are never kept. Pure apart from Redis.
 */
export interface KV { get(k: string): Promise<string | null>; set(k: string, v: string, ex: 'EX', s: number): Promise<unknown>; del(k: string): Promise<unknown> }
export interface RememberedPhoto { mediaId: string; mime: string; at: number }

export const LAST_PHOTO_TTL_S = 600;
const KEY = (phone: string) => `lastphoto:${phone}`;

export async function rememberPhoto(kv: KV, phone: string, p: { mediaId: string; mime: string }, now = Date.now()): Promise<void> {
  await kv.set(KEY(phone), JSON.stringify({ mediaId: p.mediaId, mime: p.mime, at: now } satisfies RememberedPhoto), 'EX', LAST_PHOTO_TTL_S);
}

export async function recallPhoto(kv: KV, phone: string, now = Date.now()): Promise<RememberedPhoto | null> {
  const raw = await kv.get(KEY(phone));
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as RememberedPhoto;
    if (typeof p.mediaId !== 'string' || !p.mediaId || now - Number(p.at) > LAST_PHOTO_TTL_S * 1000) return null;
    return p;
  } catch { return null; }
}

/** A photo the bot judged to be a bank alert or a supplier receipt is private money paperwork: never kept for "make a flyer with this". */
export const shouldKeepPhoto = (brain: { intent?: string; bank_alert?: { is_bank_alert?: boolean; is_supplier_receipt?: boolean } | null }): boolean =>
  !(brain.intent === 'VERIFY_BANK_ALERT' || brain.bank_alert?.is_bank_alert || brain.bank_alert?.is_supplier_receipt);

export const forgetPhoto = (kv: KV, phone: string): Promise<unknown> => kv.del(KEY(phone));

/** A photo that a typed request has already used: its own "what should I do with it?" must not follow the flyer. */
export const markPhotoUsed = (kv: KV, mediaId: string): Promise<unknown> => kv.set(`photo_used:${mediaId}`, '1', 'EX', 300);
