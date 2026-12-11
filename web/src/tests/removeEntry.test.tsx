import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.GEMINI_API_KEY = 'x'; });
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const st = vi.hoisted(() => ({ session: { business: { id: 'b1' }, sub: 'u1', readOnly: false } as Record<string, any>, tx: null as null | { batch_id: string; status: string }, lookups: [] as Record<string, unknown>[], rpcs: [] as Record<string, unknown>[], rpc: { data: 1 as unknown, error: null as unknown } }));
vi.mock('@/lib/auth', () => ({ requireSession: async () => st.session, READ_ONLY_MESSAGE: 'Read-only admin view: nothing can be changed here.' }));
vi.mock('@/lib/supabase', () => {
  const lookup = () => { const eq: Record<string, unknown> = {}; const q: any = { select: () => q, eq: (c: string, v: unknown) => { eq[c] = v; return q; }, maybeSingle: async () => { st.lookups.push({ ...eq }); return { data: st.tx, error: null }; } }; return q; };
  return { db: { from: () => lookup(), rpc: async (name: string, args: Record<string, unknown>) => { st.rpcs.push({ name, ...args }); return st.rpc; } } };
});

import { removeEntry } from '@/app/(app)/ledger/actions';
import RemoveEntry from '@/components/RemoveEntry';
import ProfileForm from '@/app/(app)/settings/ProfileForm';

const ID = '11111111-1111-4111-8111-111111111111';
const form = (id: string) => { const f = new FormData(); f.set('id', id); return f; };
beforeEach(() => { st.session = { business: { id: 'b1' }, sub: 'u1', readOnly: false }; st.tx = { batch_id: 'batch-1', status: 'confirmed' }; st.lookups = []; st.rpcs = []; st.rpc = { data: 1, error: null }; });

describe('removing an older entry from the app', () => {
  it('removes it for the signed-in shop only, recording who, and says the numbers are corrected', async () => {
    const r = await removeEntry(null, form(ID));
    expect(r).toEqual({ ok: true, message: 'Removed. Your numbers are corrected.' });
    expect(st.lookups).toEqual([{ id: ID, business_id: 'b1' }]);                         // the row is looked up inside the signed-in shop
    expect(st.rpcs).toEqual([{ name: 'void_batch', p_business_id: 'b1', p_batch_id: 'batch-1', p_user_id: 'u1', p_reason: 'removed by the owner in the app', p_max_age_days: 90 }]);
  });
  it('an entry of another shop (not found inside this shop) is never removed', async () => { st.tx = null; expect((await removeEntry(null, form(ID))).ok).toBe(false); expect(st.rpcs).toHaveLength(0); });
  it('a made-up id, an empty id and an id that is not a uuid are refused before the database is asked', async () => {
    for (const bad of ['', 'abc', "1' or '1'='1", '../../x']) expect((await removeEntry(null, form(bad))).ok).toBe(false);
    expect(st.lookups).toHaveLength(0); expect(st.rpcs).toHaveLength(0);
  });
  it('the read-only admin view can change nothing', async () => { st.session.readOnly = true; expect((await removeEntry(null, form(ID))).message).toMatch(/Read-only/); expect(st.rpcs).toHaveLength(0); });
  it('an entry already removed is not removed again', async () => { st.tx = { batch_id: 'batch-1', status: 'undone' }; const r = await removeEntry(null, form(ID)); expect(r).toEqual({ ok: true, message: 'That entry is already removed.' }); expect(st.rpcs).toHaveLength(0); });
  it('older than 90 days is refused with a clear reason; a database error says nothing was changed; several lines say how many', async () => {
    st.rpc = { data: 0, error: null }; expect((await removeEntry(null, form(ID))).message).toMatch(/older than 90 days/);
    st.rpc = { data: null, error: { message: 'down' } }; expect((await removeEntry(null, form(ID))).message).toMatch(/Nothing was changed/);
    st.rpc = { data: 3, error: null }; expect((await removeEntry(null, form(ID))).message).toMatch(/Removed 3 entries saved together/);
  });
  it('the button asks first: nothing is removed by one tap, and the question says what will happen', () => {
    const html = renderToStaticMarkup(<RemoveEntry id={ID} amount="₦6,000,000" />);
    expect(html).toContain('Remove this entry'); expect(html).not.toContain('Yes, remove'); expect(html).not.toContain('name="id"');
  });
});

describe('the video theme setting on the free plan', () => {
  it('shows a clear lock instead of dead radio buttons: the current theme, which plans unlock the rest, and a button that opens the plans', () => {
    const html = renderToStaticMarkup(<ProfileForm name="Acenook" rc="" theme="clean_minimalist" themesLocked bot="2348000000000" />);
    expect(html).toContain('lucide-lock'); expect(html).toContain('Clean minimalist'); expect(html).toContain('Starter and Growth'); expect(html).toMatch(/Luxury boutique.*Outdoor lifestyle/);
    expect(html).toContain('href="https://wa.me/2348000000000?text=PLANS"'); expect(html).toContain('Unlock on WhatsApp');
    expect(html).not.toContain('type="radio"'); expect(html).toMatch(/<input type="hidden" name="theme" value="clean_minimalist"/);
  });
  it('on a paid plan the three themes are real, selectable options', () => {
    const html = renderToStaticMarkup(<ProfileForm name="Acenook" rc="" theme="luxury_boutique" themesLocked={false} />);
    expect(html.match(/type="radio"/g)).toHaveLength(3); expect(html).not.toMatch(/<fieldset[^>]*disabled/); expect(html).not.toMatch(/<input[^>]*disabled=""/); expect(html).toMatch(/checked="" value="luxury_boutique"/);
  });
});
