/** The staff page in the app: what staff see and can reach. The strong guarantees (staff are refused by every owner page and route) are tested with the real session code in staffSession.test.ts. */
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import EntryForm from '@/components/EntryForm';

describe('the staff form', () => {
  const staff = renderToStaticMarkup(<EntryForm staff customers={['Secret Customer']} owing={[{ name: 'Debtor Name', owes: 99999 }]} kinds={['sale', 'customer_paid']} />);
  it('offers only the kinds given: a sale and a customer payment, no expense unless the owner allowed it', () => {
    expect(staff).toContain('Sale'); expect(staff).toContain('Customer paid'); expect(staff).not.toContain('>Expense<');
    expect(renderToStaticMarkup(<EntryForm staff customers={[]} owing={[]} kinds={['sale', 'customer_paid', 'expense']} />)).toContain('>Expense<');
  });
  it('shows no debts and has no way to choose another day; it shows customer names only if the page gave it names (the owner\'s switch decides that, tested in staffLists.test.tsx)', () => {
    expect(staff).not.toContain('Debtor Name'); expect(staff).not.toContain('99,999'); expect(staff).not.toContain('another day'); expect(staff).not.toContain('type="date"');
    expect(renderToStaticMarkup(<EntryForm staff customers={[]} owing={[]} />)).not.toContain('<option');
  });
  it('the owner\'s form is unchanged: all three kinds, the day choice, and the customer names', () => {
    const owner = renderToStaticMarkup(<EntryForm customers={['Femi Ade']} owing={[]} />);
    expect(owner).toContain('>Expense<'); expect(owner).toContain('another day'); expect(owner).toContain('Femi Ade');
  });
});

describe('who may call getAnySession', () => {
  // The owner session (getSession) is refused to staff by default. Only these few files may let a staff member in; adding one is a deliberate decision that changes this list.
  const ALLOWED = ['app/api/entries/route.ts', 'app/api/receipts/route.ts', 'app/api/rooms/route.ts', 'app/login/page.tsx', 'app/page.tsx'];
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const root = path.resolve(__dirname, '..');
  it('only the entry, receipt and room-bill routes and the two redirect pages use it', () => {
    const users = walk(path.join(root, 'app')).filter((f) => /\.(ts|tsx)$/.test(f) && /getAnySession\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
    expect(users).toEqual([...ALLOWED].sort());
  });
  it('the staff pages use requireStaffSession, and nothing under the owner app does', () => {
    for (const f of walk(path.join(root, 'app', 'staff'))) if (/page\.tsx$/.test(f)) expect(fs.readFileSync(f, 'utf8')).toContain('requireStaffSession');
    for (const f of walk(path.join(root, 'app', '(app)'))) expect(fs.readFileSync(f, 'utf8'), f).not.toContain('requireStaffSession');
  });
  it('the staff page reads only this person\'s own entries; it reads customers only behind the owner\'s switch, and then only their names; never debts, costs or profit', () => {
    const page = fs.readFileSync(path.join(root, 'app', 'staff', 'page.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(page).toContain(".eq('logged_by_user_id', s.sub)");
    expect(page).toContain("namesOn ? ("); expect(page).toContain("from('customers').select('name')");
    expect(page.match(/from\('customers'\)/g)).toHaveLength(1);
    for (const bad of ['outstanding_debt', 'cost_price', 'profit', 'total_spent', 'phone_number']) expect(page).not.toContain(bad);
  });
  it('the product and customer pages never name a cost, a phone number, a total spent or a debt column', () => {
    for (const f of ['products', 'customers']) {
      const src = fs.readFileSync(path.join(root, 'app', 'staff', f, 'page.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const bad of ['cost_price', 'previous_cost', 'phone_number', 'total_spent', 'outstanding_debt', 'sku_code', 'margin']) expect(src, `${f}: ${bad}`).not.toContain(bad);
      expect(src).toContain('requireStaffSession');
    }
  });
});
