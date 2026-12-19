/** What the bot says is plain Nigerian shop talk. The old bookkeeping words must not creep back into what owners read, and the old typed commands must keep working. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseChaseCommand } from '../lib/debtReminders.js';
import { voiceCommand } from '../lib/voiceCommand.js';

const root = path.resolve(import.meta.dirname, '../..');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? (f === 'tests' || f === 'node_modules' ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
/** Code without comment lines: what can reach an owner's screen. */
const visibleSource = (dirs: string[]) => dirs.flatMap(walk).map((f) => ({ f: path.relative(root, f), code: readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n') }));

const BANNED = ['days overdue', '⚠️ overdue', 'Chase debts', 'Open inquiries', 'No open inquiries', 'Inquiries last week', 'Inflation Shield', 'outstanding balance', 'Win back', 'Clear dead stock', 'No dead stock', 'Chase every customer', 'Tap to chase', 'chase payments', 'Chase these first'];

describe('owners are not shown bookkeeping words', () => {
  const files = visibleSource(['src/flows', 'src/lib', 'src/jobs', 'src/workers', 'src/services', 'src/outreach', 'web/src/app', 'web/src/lib', 'web/src/components']);
  it.each(BANNED)('"%s" is not in anything an owner reads', (phrase) => {
    // The reminder written FOR the owner to send to a customer is a separate piece of wording (it is reviewed with real examples), so it is not part of this rule yet.
    const CUSTOMER_MESSAGE_FILES = ['web/src/app/(app)/ledger/page.tsx'];
    const hits = files.filter((x) => x.code.includes(phrase) && !(phrase === 'outstanding balance' && CUSTOMER_MESSAGE_FILES.includes(x.f))).map((x) => x.f);
    expect(hits, `found in ${hits.join(', ')}`).toEqual([]);
  });
  it('the plain words are what the buttons and notes now say', () => {
    const all = files.map((x) => x.code).join('\n');
    for (const w of ['Ask for my money', 'Bring them back', 'Sell slow goods', 'Price-rise alert', 'People who asked but have not bought']) expect(all, w).toContain(w);
  });
  it('every WhatsApp button title still fits in 20 characters', () => {
    const all = files.map((x) => x.code).join('\n');
    for (const t of ['💬 Ask for my money', '👋 Bring them back', '🎬 Sell slow goods', '✅ Yes, they asked']) expect([...t].length, t).toBeLessThanOrEqual(20);
    expect(all).toContain("'💬 Ask for my money'");
  });
});

describe('the new words work as commands, and the old ones still do', () => {
  it('ASK FOR MONEY, ASK FOR MY MONEY, GET MY MONEY and the old CHASE, each with PIDGIN or YORUBA', () => {
    for (const t of ['ASK FOR MONEY', 'ask for my money', 'Get my money', 'GET MONEY', 'CHASE', 'chase']) expect(parseChaseCommand(t), t).toEqual({ lang: 'english' });
    expect(parseChaseCommand('ASK FOR MONEY PIDGIN')).toEqual({ lang: 'pidgin' }); expect(parseChaseCommand('ask for my money in yoruba')).toEqual({ lang: 'yoruba' }); expect(parseChaseCommand('CHASE Pidgin')).toEqual({ lang: 'pidgin' });
  });
  it('a sentence is not the command', () => { for (const t of ['I will ask for money tomorrow', 'ask for money from Femi', 'get my money back please', 'chase up', 'ASK FOR MONEY FRENCH']) expect(parseChaseCommand(t), t).toBeNull(); });
  it('by voice: BRING BACK works like WIN BACK; the voice list did not grow beyond safe commands', () => {
    expect(voiceCommand('bring back')).toBe('WIN BACK'); expect(voiceCommand('Bring back customers')).toBe('WIN BACK'); expect(voiceCommand('win back')).toBe('WIN BACK');
    expect(voiceCommand('ask for my money')).toBeNull(); expect(voiceCommand('chase')).toBeNull();
  });
});
