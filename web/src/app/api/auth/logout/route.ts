import { NextResponse } from 'next/server';
import { endCurrentSession } from '@/lib/auth';
import { requestOriginOk } from '@/lib/origin';

export async function POST(req: Request) {
  if (!requestOriginOk(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  await endCurrentSession();
  return NextResponse.json({ ok: true });
}
