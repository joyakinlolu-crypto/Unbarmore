import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { db } from '@/lib/supabase';

export const runtime = 'nodejs';

/** The signed-in owner's devices: newest activity first. Only their own sessions, never another user's. */
export async function GET() {
  const s = await getSession();
  if (!s || s.readOnly) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { data, error } = await db.from('web_sessions').select('id, device_label, created_at, last_seen_at, expires_at')
    .eq('user_id', s.sub).is('revoked_at', null).gt('expires_at', new Date().toISOString()).order('last_seen_at', { ascending: false }).limit(20);
  if (error) return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  return NextResponse.json({ sessions: (data ?? []).map((r) => ({ ...r, current: r.id === s.sid })) }, { headers: { 'cache-control': 'no-store' } });
}
