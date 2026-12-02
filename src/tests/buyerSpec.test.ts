import { describe, expect, it } from 'vitest';
import { parseBuyerSpec } from '../lib/buyerSpec.js';

const single = (name: string) => ({ kind: 'single', name });
const split = (...p: [string, number][]) => ({ kind: 'split', parts: p.map(([name, qty]) => ({ name, qty })) });
const bad = (reason: string) => ({ kind: 'invalid', reason });

describe('one buyer for the whole sale', () => {
  it.each([
    ['Segun Obanla', 'Segun Obanla'], ['for Mama Tunde', 'Mama Tunde'], ['To Ada', 'Ada'], ['buyer: Ada Eze', 'Ada Eze'], ['Buyer Ada Eze', 'Ada Eze'],
    ['customer - Chief Okafor', 'Chief Okafor'], ['that was for Mrs Olanrewaju', 'Mrs Olanrewaju'], ['it was Mama Tunde', 'Mama Tunde'], ['The buyer is Femi', 'Femi'],
    ['Sold to Segun Obanla', 'Segun Obanla'], ['segun obanla', 'Segun Obanla'], ['SEGUN OBANLA', 'Segun Obanla'], ['  Segun   Obanla  ', 'Segun Obanla'],
    ['Mrs. Olanrewaju.', 'Mrs. Olanrewaju'], ["Ngozi O'Brien", "Ngozi O'Brien"], ['Ọlá Adé', 'Ọlá Adé'], ['Anne-Marie Jones', 'Anne-Marie Jones'], ['Alhaji Musa!', 'Alhaji Musa'],
  ])('%s', (text, name) => expect(parseBuyerSpec(text)).toEqual(single(name)));
});

describe('a sale shared between buyers (quantities must be given)', () => {
  it.each([
    ['3 Segun Obanla and 2 Mrs Olanrewaju', [['Segun Obanla', 3], ['Mrs Olanrewaju', 2]]],
    ['3 to Segun Obanla, 2 to Mrs Olanrewaju', [['Segun Obanla', 3], ['Mrs Olanrewaju', 2]]],
    ['Sold 3 bottles to Segun Obanla and 2 bottle to Mrs Olanrewaju', [['Segun Obanla', 3], ['Mrs Olanrewaju', 2]]],   // the owner's own words
    ['Segun Obanla 3, Mrs Olanrewaju 2', [['Segun Obanla', 3], ['Mrs Olanrewaju', 2]]],
    ['Segun Obanla - 3; Mrs Olanrewaju - 2', [['Segun Obanla', 3], ['Mrs Olanrewaju', 2]]],
    ['3 cases Ada & 2 cases Femi', [['Ada', 3], ['Femi', 2]]],
    ['2.5 yards Ada and 1.5 yards Femi', [['Ada', 2.5], ['Femi', 1.5]]],
    ['3x Ada + 2x Femi', [['Ada', 3], ['Femi', 2]]],
    ['ada 3 and femi 2', [['Ada', 3], ['Femi', 2]]],
    ['3 Ada, 1 Femi, 1 Tunde', [['Ada', 3], ['Femi', 1], ['Tunde', 1]]],
    ['3 Ada and 2 ada', [['Ada', 5]]],                                       // the same person twice is added up
  ])('%s', (text, parts) => expect(parseBuyerSpec(text)).toEqual(split(...(parts as [string, number][]))));
  it('one name with a quantity is a split of one part (the caller checks it against the sale)', () => {
    expect(parseBuyerSpec('3 Segun')).toEqual(split(['Segun', 3]));
  });
});

describe('says exactly why it cannot read something (nothing is guessed)', () => {
  it.each([
    ['', 'empty'], ['   ', 'empty'], [null, 'empty'], [undefined, 'empty'],
    ['cancel', 'cancel'], ['No', 'cancel'], ['skip', 'cancel'], ['never mind', 'cancel'], ['stop', 'cancel'],
    ['Segun and Mrs Olanrewaju', 'several_names_no_quantities'], ['Ada, Femi', 'several_names_no_quantities'],
    ['3 Segun and Mrs Olanrewaju', 'mixed'], ['Ada and 2 Femi', 'mixed'],
    ['7k', 'no_name'], ['35000', 'no_name'], ['12', 'no_name'], ['A', 'no_name'], ['for', 'no_name'], ['buyer:', 'no_name'], ['customer', 'no_name'],     // nothing that could be a name
    ['₦7,000', 'bad_name'], ['me', 'bad_name'], ['someone', 'bad_name'], ['walk-in', 'bad_name'], ['@ada', 'bad_name'], ['0 Ada', 'bad_name'],   // looks like a name but is not one
  ])('%s → %s', (text, reason) => expect(parseBuyerSpec(text as never)).toEqual(bad(reason)));
  it('never throws and never returns a name with digits or symbols, whatever it is given', () => {
    for (const t of ['x'.repeat(500), '🙂🙂', '3 3 3', ',,,', 'and', '& &', '1,2,3', 'Ada 3 4', '(((', '3 to', 'to to to', '%$#', 'Segun\nObanla']) {
      const r = parseBuyerSpec(t);
      if (r.kind === 'single') expect(r.name).toMatch(/^[\p{L}][\p{L}\p{M}.'’\- ]*$/u);
      if (r.kind === 'split') for (const p of r.parts) { expect(p.qty).toBeGreaterThan(0); expect(p.name).toMatch(/^[\p{L}]/u); }
    }
  });
});
