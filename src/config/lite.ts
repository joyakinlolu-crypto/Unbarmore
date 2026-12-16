/**
 * The Lite plan (5,000 naira a month) is built but NOT OFFERED until LITE_ENABLED=true. Until then nobody is shown it, nobody can pay for it, and every shop's plan,
 * price and messages are exactly as before. Only an admin GRANT can put a shop on it (to try it). Switch off again and no new Lite shop can start; shops already on
 * Lite keep it until it lapses.
 */
export const liteEnabled = (e: Record<string, string | undefined> = process.env): boolean => (e.LITE_ENABLED ?? '').toLowerCase() === 'true';
