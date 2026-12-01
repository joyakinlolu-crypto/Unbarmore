import { NextResponse, type NextRequest } from 'next/server';
import { getSession, endSession } from '@/lib/auth';
import { requestOriginOk } from '@/lib/origin';
import { db } from '@/lib/supabase';

export const runtime = 'nodejs';

/** Log one device out. If it is the device you are on, the cookie goes too. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!requestOriginOk(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const s = await getSession();
  if (!s || s.readOnly) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 });
  const { data, error } = await db.rpc('revoke_web_session', { p_user_id: s.sub, p_session_id: id, p_reason: 'user' });
  if (error) return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  if (id === s.sid) await endSession();
  return NextResponse.json({ ok: true, ended: data === true, self: id === s.sid });
}
