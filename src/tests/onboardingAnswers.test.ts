import { describe, expect, it } from 'vitest';
import { isSkip, parseAbout, parseHeard, parseKind } from '../lib/onboardingAnswers.js';

describe('"what do you sell or do?": any wording, kept as they said it', () => {
  it.each([
    ['Ankara and lace', 'Ankara and lace'],
    ['I sell pure honey and groundnut oil.', 'pure honey and groundnut oil'],
    ['we deal in hair and wigs', 'hair and wigs'],
    ['I dey sell shoes', 'shoes'],
    ['na cakes and small chops', 'cakes and small chops'],
    ['Skincare', 'Skincare'],
    ['  I do   makeup   and gele  ', 'makeup and gele'],
  ])('%s → %s', (raw, kept) => { expect(parseAbout(raw)).toBe(kept); });

  it.each(['skip', 'Skip.', 'no', 'later', 'hi', 'Good morning', 'ok', 'yes', '12345', '??', '', '   ', 'menu'])('"%s" is not an answer', (raw) => { expect(parseAbout(raw)).toBeNull(); });

  it('a very long answer is cut to one tidy line', () => {
    const long = parseAbout(`${'Fabrics and lace and shoes and bags '.repeat(10)}`)!;
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('"how did you hear about us?": channel words in any form, otherwise it is a name', () => {
  it.each([
    ['Facebook', 'facebook'], ['I saw it on FB', 'facebook'], ['instagram', 'instagram'], ['IG', 'instagram'], ['tiktok', 'tiktok'], ['Tik Tok', 'tiktok'],
    ['radio', 'radio'], ['I heard it on the radio', 'radio'], ['whatsapp status', 'whatsapp'], ['Google', 'google'],
    ['a friend', 'friend'], ['my sister', 'friend'], ['someone told me', 'friend'], ['Friend', 'friend'],
  ])('%s → %s', (raw, heard) => { expect(parseHeard(raw)).toBe(heard); });

  it.each(['Ada Fabrics', '08031234567', 'UNBAR-AB12', 'Mama Tunde Stores', 'Statuesque Boutique'])('"%s" is a name or code, not a channel', (raw) => { expect(parseHeard(raw)).toBeNull(); });
});

describe('skip words', () => {
  it.each(['skip', 'Skip', 'no', 'none', 'nil', 'later', 'not now', 'n/a', '-'])('%s', (w) => { expect(isSkip(w)).toBe(true); });
  it.each(['Ada Fabrics', 'nobody told me about Ada', 'now', 'sold 2 lace 50k'])('"%s" is not a skip', (w) => { expect(isSkip(w)).toBe(false); });
});

describe('parseKind: products, services or both', () => {
  it.each([
    ['products', 'products'], ['Products', 'products'], ['I sell goods', 'products'], ['items', 'products'],
    ['services', 'services'], ['na service', 'services'], ['I render services', 'services'], ['my work', 'services'],
    ['both', 'both'], ['both o', 'both'], ['products and services', 'both'], ['goods and services', 'both'], ['I sell products and also do services', 'both'],
  ])('"%s" means %s', (said, kind) => expect(parseKind(said)).toBe(kind));
  it.each(['', 'skip', 'hmm', 'Ada Fabrics', '👍'])('"%s" is not clear', (said) => expect(parseKind(said)).toBeNull());
});
