import { NextResponse, type NextRequest } from 'next/server';
import { endSession, getSession } from '@/lib/auth';
import { requestOriginOk } from '@/lib/origin';
import { db } from '@/lib/supabase';

export const runtime = 'nodejs';

/** `{ includeThisDevice: true }` = log out everywhere; otherwise every device EXCEPT this one. */
export async function POST(req: NextRequest) {
  if (!requestOriginOk(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const s = await getSession();
  if (!s || s.readOnly) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { includeThisDevice?: boolean } | null;
  const all = body?.includeThisDevice === true;
  // A cookie without a session id (issued before this feature) can not be told apart from the others, so for it "everywhere" is the only honest option.
  const except = all || !s.sid ? null : s.sid;
  const { data, error } = await db.rpc('revoke_all_web_sessions', { p_user_id: s.sub, p_except: except, p_reason: all || !s.sid ? 'logout_all' : 'logout_others' });
  if (error) return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  if (except === null) await endSession();
  return NextResponse.json({ ok: true, ended: data, thisDeviceLoggedOut: except === null });
}
