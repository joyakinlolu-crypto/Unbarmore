import { withExpiry } from './effectiveTier';
import 'server-only';
import crypto from 'node:crypto';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { after } from 'next/server';
import { redirect } from 'next/navigation';
import { db } from './supabase';
import { ADMIN_COOKIE, SESSION_ABSOLUTE_DAYS, SESSION_COOKIE, SESSION_DAYS, VIEWAS_COOKIE, sessionCookieOptions, signSession, verifyAdmin, verifySession, verifyViewAs, type SessionClaims } from './jwt';
import { deviceLabel, evaluateSession, type SessionRow } from './sessionPolicy';

export const hashToken = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
export const newRawToken = () => crypto.randomBytes(32).toString('hex');

export interface Business {
  id: string; name: string; owner_phone: string; rc_number: string | null; studio_theme: string;
  subscription_tier: 'trial' | 'free_limited' | 'lite' | 'starter_5k' | 'growth_15k';
  billing_cycle: 'monthly' | 'annual'; subscription_expires_at: string; trial_ends_at: string;
  referral_code: string; referral_wallet_ngn: number; total_value_recovered_ngn: number;
  google_sheet_id: string | null; business_category: string | null;
  logo_url: string | null; created_at: string; videos_used_this_month: number; staff_can_record_expenses_and_restock?: boolean | null; tabs_enabled?: boolean | null; staff_can_see_customer_names?: boolean | null;
  /** "Pay to" on every invoice (MY ACCOUNT on WhatsApp, or Settings). */
  pay_details?: string | null;
}
/** `readOnly`/`viewingAs`: the platform admin is looking at this shop as its owner would. Every write path must refuse when `readOnly`. */
export interface Session extends SessionClaims { business: Business; readOnly?: boolean; viewingAs?: boolean }

export const READ_ONLY_MESSAGE = 'Read-only admin view: nothing can be changed here.';

export async function redeemToken(raw: string): Promise<SessionClaims | null> {
  if (!/^[a-f0-9]{64}$/.test(raw)) return null;
  const { data, error } = await db.rpc('consume_magic_token', { p_token_hash: hashToken(raw) });
  const row = (data as { user_id: string; business_id: string; role: string }[] | null)?.[0];
  if (error || !row) return null;
  return { sub: row.user_id, business_id: row.business_id, role: row.role === 'staff' ? 'staff' : 'owner' };
}

/**
 * Logs the person in on THIS device: creates a tracked session (so it can be ended from the Settings list) and sets the cookie.
 * If the session table is unavailable (migration 027 not applied, or a database blip) the person still gets in with an untracked 30-day cookie
 * rather than losing a login link that was just used up; that cookie can still be ended by "log out everywhere".
 */
export async function startSession(claims: SessionClaims) {
  const jar = await cookies();
  let sid: string | undefined;
  try {
    const ua = (await headers()).get('user-agent');
    const { data, error } = await db.rpc('create_web_session', { p_user_id: claims.sub, p_business_id: claims.business_id, p_device_label: deviceLabel(ua), p_absolute_days: SESSION_ABSOLUTE_DAYS });
    if (error) console.error('[session] create_web_session failed, issuing an untracked session:', error.message);
    else if (typeof data === 'string') sid = data;
  } catch (e) { console.error('[session] create_web_session threw, issuing an untracked session:', e); }
  const at = Math.floor(Date.now() / 1000);
  jar.set(SESSION_COOKIE, await signSession({ ...claims, ...(sid ? { sid, at } : {}) }, at), sessionCookieOptions(SESSION_DAYS * 86400));
  return sid;
}

export async function endSession() { (await cookies()).delete(SESSION_COOKIE); }

/** Log out THIS device for real: end its session row (so a copied cookie stops working too), then remove the cookie. */
export async function endCurrentSession() {
  const jar = await cookies();
  const c = await verifySession(jar.get(SESSION_COOKIE)?.value);
  if (c?.sid) { try { await db.rpc('revoke_web_session', { p_user_id: c.sub, p_session_id: c.sid, p_reason: 'logout' }); } catch (e) { console.error('[session] revoke on logout failed:', e); } }
  jar.delete(SESSION_COOKIE);
}

const isMissing = (e: { code?: string } | null) => !!e && ['42703', '42P01', 'PGRST204', 'PGRST205'].includes(String(e.code));

/**
 * Cookie → JWT → live DB check. The JWT alone is not enough: a deactivated user, a deleted business or an ended session
 * must lose access immediately, not when the cookie runs out.
 */
const loadSession = cache(async (): Promise<Session | null> => {
  const jar = await cookies();
  // Admin "view as shop": needs BOTH a valid admin cookie and a valid view-as cookie. Never writable, never a real user.
  const viewId = await verifyViewAs(jar.get(VIEWAS_COOKIE)?.value);
  if (viewId && (await verifyAdmin(jar.get(ADMIN_COOKIE)?.value))) {
    const { data, error } = await db.from('businesses').select('*').eq('id', viewId).maybeSingle();
    if (error) throw new Error(`view-as lookup failed: ${error.message}`);
    return data ? { sub: 'admin', business_id: viewId, role: 'owner', business: data as Business, readOnly: true, viewingAs: true } : null;
  }
  const claims = await verifySession(jar.get(SESSION_COOKIE)?.value);
  if (!claims) return null;
  const userQ = async () => {
    const q = (cols: string) => db.from('business_users').select(cols).eq('id', claims.sub).eq('business_id', claims.business_id).maybeSingle();
    const r = await q('id, role, is_active, sessions_valid_after, businesses(*)');
    return isMissing(r.error) ? q('id, role, is_active, businesses(*)') : r; // database without migration 027: no "log out everywhere" marker yet
  };
  const sessQ = () => db.from('web_sessions').select('id, revoked_at, expires_at, last_seen_at').eq('id', claims.sid!).eq('user_id', claims.sub).maybeSingle();
  const both = () => Promise.all([userQ(), claims.sid ? sessQ() : Promise.resolve(null)]);
  let [u, ss] = await both();
  if (u.error || (ss?.error && !isMissing(ss.error))) [u, ss] = await both(); // one retry for a network blip
  // A failed lookup is NOT "logged out": throw so the user sees an error page and can retry, instead of being bounced to /login.
  if (u.error) throw new Error(`session lookup failed: ${u.error.message}`);
  if (ss?.error && !isMissing(ss.error)) throw new Error(`session row lookup failed: ${ss.error.message}`);
  const row = u.data as unknown as { is_active: boolean; role: 'owner' | 'staff'; sessions_valid_after?: string | null; businesses: Business } | null;
  if (!row || !row.is_active || (row.role !== 'owner' && row.role !== 'staff')) return null;
  // A staff member of a shop that is no longer on a plan with staff gets nothing (the same rule as WhatsApp).
  const biz = withExpiry(row.businesses);          // a plan that has run out counts as the free plan even if the hourly job is late
  if (row.role === 'staff' && !['growth_15k'].includes(biz.subscription_tier)) return null;
  const sess = (ss?.error ? null : (ss?.data as (SessionRow & { last_seen_at: string }) | null)) ?? null;
  if (evaluateSession(claims, sess, row.sessions_valid_after ?? null) !== 'ok') return null;
  // "Last used" for the device list, at most about once an hour per device.
  if (claims.sid && sess && Date.now() - Date.parse(sess.last_seen_at) > 3600_000) {
    try { after(async () => { await db.rpc('touch_web_session', { p_session_id: claims.sid }); }); } catch { /* outside a request: skip */ }
  }
  return { ...claims, role: row.role, business: biz };   // the role comes from the DATABASE, never from the cookie
});

/**
 * THE OWNER'S SESSION. Staff never get one: every owner page and route calls this, so a staff member is refused everywhere by default.
 * Only the few places made for staff call `getAnySession` / `requireStaffSession` below.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const s = await loadSession();
  return s && s.role === 'owner' ? s : null;
});

/** An owner OR a staff member. Used only by the entry and receipt routes, which pass the person on to the WhatsApp side that applies the real permissions. */
export const getAnySession = loadSession;

export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) {
    // A staff member who opened an owner page goes to their own page, not to a login loop.
    const any = await loadSession();
    redirect(any?.role === 'staff' ? '/staff' : '/login');
  }
  return s;
}

/** The staff member's own pages. An owner who lands here goes to the dashboard. */
export async function requireStaffSession(): Promise<Session> {
  const s = await loadSession();
  if (!s) redirect('/login');
  if (s.role !== 'staff') redirect('/dashboard');
  return s;
}
