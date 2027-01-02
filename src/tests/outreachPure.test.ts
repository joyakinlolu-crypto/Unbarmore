import { describe, expect, it } from 'vitest';
// These tests describe the three-troubles question; the clarity question (from OUTREACH_CLARITY_FROM) has its own tests below, with fixed dates.
process.env.OUTREACH_CLARITY_FROM = '2099-01-01';
import { firstNgMobile, normaliseNgMobile } from '../outreach/phone.js';
import { linkBaseFrom, loadOutreachConfig } from '../outreach/config.js';
import { cleanArea, displayName, OPT_OUT_LINE, renderMessage, stripUrls, TIPS, waMeUrl } from '../outreach/scripts.js';
import type { Lead } from '../outreach/types.js';

describe('Nigerian mobile numbers', () => {
  it('every common way of writing one becomes 234XXXXXXXXXX', () => {
    for (const raw of ['0803 123 4567', '+234 803 123 4567', '2348031234567', '(0803) 1234567', '803-123-4567', '08031234567', '+2348031234567', '0803.123.4567', ' 0803 123 4567 ', '+234 0803 123 4567']) expect(normaliseNgMobile(raw), raw).toBe('2348031234567');
  });
  it('accepts every mobile prefix family', () => {
    for (const p of ['701', '702', '705', '708', '709', '802', '803', '805', '807', '808', '809', '810', '813', '816', '818', '819', '901', '903', '907', '909', '911', '915', '918', '919']) expect(normaliseNgMobile(`0${p}1234567`), p).toBe(`234${p}1234567`);
  });
  it('refuses landlines, toll-free, premium, wrong length and junk', () => {
    for (const bad of ['01 234 5678', '02 234 5678', '0123456789', '08001234567', '07001234567', '0803 123 456', '0803 123 45678', '12345', '', 'call us', '08030000000', '+1 415 555 2671', '0801 1234567', '0910 1234567', '234 80 3123 456']) expect(normaliseNgMobile(bad), bad).toBeNull();
  });
  it('null and undefined are simply no number', () => { expect(normaliseNgMobile(null)).toBeNull(); expect(normaliseNgMobile(undefined)).toBeNull(); });
  it('a field with several numbers gives the first real mobile, skipping landlines', () => {
    expect(firstNgMobile('01 234 5678, 0803 123 4567')).toBe('2348031234567');
    expect(firstNgMobile('0701 234 5678 / 0803 123 4567')).toBe('2347012345678');
    expect(firstNgMobile('0803 123 4567 or 0701 234 5678')).toBe('2348031234567');
    expect(firstNgMobile('Tel: 0803 123 4567; Fax: 01 234 5678')).toBe('2348031234567');
    expect(firstNgMobile('08031234567 07012345678')).toBe('2348031234567');
    expect(firstNgMobile('01 234 5678')).toBeNull(); expect(firstNgMobile('')).toBeNull();
  });
});

describe('settings', () => {
  it('everything is off or empty by default: disabled, no claims, safe caps, a batch of 20', () => {
    const c = loadOutreachConfig({});
    expect(c).toMatchObject({ enabled: false, operatorPhone: null, apifyToken: null, targets: [], batchSize: 20, monthlyCapUsd: 5, runCapUsd: 1, maxPlacesPerRun: 40, verifiedWinClaim: '', batchDeadlineClaim: '', retentionDays: 90, searchCooldownDays: 60, actorId: 'compass~crawler-google-places' });
    expect(loadOutreachConfig({ OUTREACH_SEARCH_COOLDOWN_DAYS: '30' }).searchCooldownDays).toBe(30); expect(loadOutreachConfig({ OUTREACH_SEARCH_COOLDOWN_DAYS: '0' }).searchCooldownDays).toBe(1);
  });
  it('reads the values, cleans the operator number, and keeps every number inside safe limits', () => {
    const c = loadOutreachConfig({ OUTREACH_ENABLED: 'TRUE', OUTREACH_OPERATOR_PHONE: '0803 123 4567', OUTREACH_LINK_BASE: 'https://api.mybiz.ng//', OUTREACH_TARGETS: 'pharmacies in Ibadan; boutiques in Lekki\nsalons in Ikeja;', OUTREACH_DAILY_BATCH: '500', OUTREACH_APIFY_MONTHLY_CAP_USD: '-3', OUTREACH_MAX_PLACES_PER_RUN: 'lots', APIFY_API_TOKEN: ' tok ', WHATSAPP_DISPLAY_NUMBER: '234700000001' });
    expect(c).toMatchObject({ enabled: true, operatorPhone: '2348031234567', linkBase: 'https://api.mybiz.ng', targets: ['pharmacies in Ibadan', 'boutiques in Lekki', 'salons in Ikeja'], batchSize: 50, monthlyCapUsd: 0, maxPlacesPerRun: 40, apifyToken: 'tok', botNumber: '234700000001' });
  });
  it('the link address must be a real one: an example copied from instructions is refused, and says so', () => {
    expect(linkBaseFrom('https://unbarmore-production.up.railway.app/')).toEqual({ linkBase: 'https://unbarmore-production.up.railway.app', linkBaseProblem: null });
    expect(linkBaseFrom('https://api.unbarmore.com')).toMatchObject({ linkBase: 'https://api.unbarmore.com' });
    for (const bad of ['https://something.up.railway.app', 'https://YOUR-RAILWAY-ADDRESS', 'http://bot.mybiz.ng', 'bot.up.railway.app', 'https://localhost:3000', 'https://xxxx.up.railway.app', 'not a url']) {
      const r = linkBaseFrom(bad); expect(r.linkBase, bad).toBeNull(); expect(r.linkBaseProblem, bad).toMatch(/is not a real address/);
    }
    expect(linkBaseFrom('')).toEqual({ linkBase: null, linkBaseProblem: 'OUTREACH_LINK_BASE is not set' }); expect(linkBaseFrom(undefined).linkBase).toBeNull();
  });
  it('a bad operator number or a broken extra-input setting never throws', () => {
    expect(loadOutreachConfig({ OUTREACH_OPERATOR_PHONE: 'abc' }).operatorPhone).toBeNull();
    expect(loadOutreachConfig({ OUTREACH_APIFY_INPUT_EXTRA: '{not json' }).extraInput).toEqual({});
    expect(loadOutreachConfig({ OUTREACH_APIFY_INPUT_EXTRA: '{"maxReviews":3}' }).extraInput).toEqual({ maxReviews: 3 });
  });
});

const lead = (over: Partial<Lead> = {}): Lead => ({ id: 'l1', code: 'k7m2p9xa', business_name: 'Ade Pharmacy', category: 'Pharmacy', city_area: 'Bodija', phone_e164: '2348031234567', source_platform: 'google_maps', source_ref: null, last_active_signal: null, is_whatsapp_valid: null, sequence_step: 0, status: 'queued', dropped_on: null, dropped_step: null, drop_no: null, opened_at: null, last_opened_at: null, last_contacted_at: null, next_followup_at: null, opt_out_reason: null, converted_business_id: null, converted_user_id: null, converted_at: null, created_at: '2026-12-12T00:00:00Z', ...over });
const none = { verifiedWinClaim: '', batchDeadlineClaim: '' };

describe('the three messages', () => {
  it('no emoji or symbol characters in any step: some phones turn them into "?" boxes on the way into WhatsApp', () => {
    const claims = { verifiedWinClaim: 'We helped a shop.', batchDeadlineClaim: 'Closing soon.' };
    for (const code of ['k7m2p9xa', 'abcdefgh', 'mnpqrstu', 'wxyz2345']) for (const step of [1, 2, 3] as const) for (const cfg of [none, claims]) {
      const m = renderMessage(lead({ code }), step, cfg);
      expect(m).not.toMatch(/\p{Extended_Pictographic}|\u{FE0F}|\u{20E3}|\u{FFFD}/u);
      expect(m).not.toMatch(/[^\x09\x0A\x20-\x7E\u20A6\u2019]/u); // plain text only (the naira sign and a curly apostrophe are the only extras)
    }
  });
  it('step 1: the opener, with the business name and area, no link', () => {
    const m = renderMessage(lead(), 1, none);
    expect(m).toMatch(/Ade Pharmacy!/); expect(m).toMatch(/I found your business on Google Maps in Bodija\./); expect(m).toContain('This is Joy from Unbarmore. I found your business on Google Maps'); expect(m).toContain('1) A customer shows a transfer alert that turns out to be fake'); expect(m).toContain('3) Customers who owe you and are slow to pay'); expect(m).toMatch(/(?:Just reply|Reply with) 1, 2 or 3/);
    expect(m).not.toMatch(/STOP/);                                                       // the opener asks a question; the opt-out line starts at step 2
  });
  it('NO message ever contains a web address, and every message stays a short chat message', () => {
    for (const step of [1, 2, 3] as const) for (const code of ['k7m2p9xa', 'abcdefgh', 'zzzzzzzz', 'm3n4p5q6']) {
      const m = renderMessage(lead({ code }), step, none);
      expect(m, `${step}`).not.toMatch(/https?:|www\.|\.com|wa\.me/i); expect(m.length).toBeLessThan(700);
    }
  });
  it('steps 2 and 3 carry the opt-out line; step 1 does not', () => {
    expect(renderMessage(lead(), 2, none)).toContain(OPT_OUT_LINE); expect(renderMessage(lead(), 3, none)).toContain(OPT_OUT_LINE); expect(renderMessage(lead(), 1, none)).not.toContain(OPT_OUT_LINE);
    expect(OPT_OUT_LINE).toBe("Reply STOP and I won't message you again.");
  });
  it('BY DEFAULT there is no invented proof and no false deadline: no money figure, no "this week", no "closing"', () => {
    for (const step of [2, 3] as const) { const m = renderMessage(lead(), step, none); expect(m).not.toMatch(/₦\s?\d|recovered|used it this week|closing|before moving to paid/i); }
  });
  it('step 2 offers the REAL free trial length with a one-word reply, and step 3 is a last message with one question', () => {
    expect(renderMessage(lead(), 2, none)).toMatch(/Reply YES and I will send the 2-minute link\. It is free for 14 days/); expect(renderMessage(lead(), 3, none)).toMatch(/Would a free 14-day test of Unbarmore be useful for Ade Pharmacy\? Reply YES and I will send the link/);
  });
  it('the two claim settings are used ONLY when set, with the lead\'s own details filled in', () => {
    const cfg = { verifiedWinClaim: 'A {category} owner in {city_area} recovered ₦40,000 in her first week.', batchDeadlineClaim: 'Our free onboarding for {city_area} ends on 20 December.' };
    expect(renderMessage(lead(), 2, cfg)).toContain('A pharmacy owner in Bodija recovered ₦40,000 in her first week.');
    expect(renderMessage(lead(), 3, cfg)).toContain('Our free onboarding for Bodija ends on 20 December.');
    expect(renderMessage(lead(), 1, cfg)).not.toContain('₦40,000');
  });
  it('a web address typed into a claim setting is removed, so a link can never reach a message', () => {
    const m = renderMessage(lead(), 2, { verifiedWinClaim: 'See https://example.com/story or www.example.com for proof.', batchDeadlineClaim: '' });
    expect(m).not.toMatch(/https?:|www\./); expect(stripUrls('go to https://x.co now')).toBe('go to now');
  });
  it('the same lead always gets the same wording, and different leads get some variety', () => {
    expect(renderMessage(lead(), 1, none)).toBe(renderMessage(lead(), 1, none));
    const set = new Set(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee', 'ffffffff', 'gggggggg', 'hhhhhhhh'].map((code) => renderMessage(lead({ code }), 1, none)));
    expect(set.size).toBeGreaterThan(1);
  });
  it('no area: the opener still reads naturally', () => { expect(renderMessage(lead({ city_area: null }), 1, none)).toMatch(/I found your business on Google Maps\. Quick question/); });
  it('every message is laid out in short paragraphs (not one block), the options are on their own lines, and no paragraph is long', () => {
    for (const step of [1, 2, 3] as const) {
      const m = renderMessage(lead(), step, none); const parts = m.split('\n\n');
      expect(parts.length, `${step}`).toBeGreaterThanOrEqual(3); for (const p of parts) expect(p.length, `${step}: ${p}`).toBeLessThan(330);
    }
    const one = renderMessage(lead(), 1, none).split('\n\n'); expect(one[3]!.split('\n')).toHaveLength(3);
  });
  it('step 1 is easy to answer: the owner can reply with a single digit, and it says where the number came from (Google Maps)', () => {
    const m = renderMessage(lead(), 1, none); expect(m).toMatch(/reply 1, 2 or 3|Reply with 1, 2 or 3/i); expect(m).toContain('Google Maps'); expect(m.length).toBeLessThan(520);
  });
  it('line breaks survive in the tap-to-send link (WhatsApp shows them as separate lines)', () => {
    const u = waMeUrl(lead(), 1, none); expect(u).toContain('%0A%0A'); expect(new URL(u).searchParams.get('text')).toBe(renderMessage(lead(), 1, none));
  });
  it('names are tidied: ALL CAPS become readable and long names are cut', () => {
    expect(displayName('ADE PHARMACY & STORES')).toBe('Ade Pharmacy & Stores'); expect(displayName('  Mama   Tunde  Fabrics ')).toBe('Mama Tunde Fabrics'); expect(displayName('A'.repeat(60)).length).toBeLessThanOrEqual(40);
    expect(displayName('GTBank')).toBe('GTBank');
  });
  it('slogans and branches after a bracket, dash or bar are dropped, and long names are cut at a whole word', () => {
    expect(displayName('Moyinsignifash Ibadan(Best fashion designer in Ibadan)')).toBe('Moyinsignifash Ibadan'); expect(displayName('Ade Pharmacy - Bodija Branch')).toBe('Ade Pharmacy');
    expect(displayName('SUAVE Empire | Quality Wears')).toBe('SUAVE Empire'); expect(displayName('Mama Tunde Fabrics [Lace & Aso Oke]')).toBe('Mama Tunde Fabrics');
    expect(displayName('The Royal Heritage Fashion Collections Limited Nigeria')).toBe('The Royal Heritage Fashion'); expect(displayName('The Royal Heritage Fashion Collections Limited Nigeria').length).toBeLessThanOrEqual(34);
    expect(displayName('(Best Tailor)')).toBe('(Best Tailor)');                                   // nothing left after cleaning: keep the original
    expect(displayName('Freshly Luxury Clothing')).toBe('Freshly Luxury Clothing');
  });
  it('an area is a place name, never an address fragment: "Shop L 7", "Block 3 Adeoyo Plaza", "12 Awolowo Road" are refused', () => {
    for (const ok of ['Bodija', 'New Bodija', 'Old Bodija', 'Ring Road', 'Surulere', 'Iwo Road', 'Challenge']) expect(cleanArea(ok), ok).toBe(ok);
    for (const bad of ['Shop L 7', 'Block 3 Adeoyo Plaza', '12 Awolowo Road', 'Plaza 2', 'Suite 4', 'No. 5 Market Road', 'Opposite Total filling station', 'Beside the church', 'Ab', '', null, undefined, 'A very long description of where this shop is located exactly']) expect(cleanArea(bad as string | null | undefined), String(bad)).toBeNull();
    expect(cleanArea(' Bodija, ')).toBe('Bodija');
  });
  it('a junk area makes the message name no place at all, never "in Shop L 7"', () => {
    const m = renderMessage(lead({ city_area: 'Shop L 7' }), 1, none);
    expect(m).toMatch(/I found your business on Google Maps\. Quick question/); expect(m).not.toMatch(/Shop L 7/);
  });
  it('the tap-to-send link opens WhatsApp on the lead with the message already typed (and encoded)', () => {
    const u = new URL(waMeUrl(lead(), 2, none));
    expect(u.origin + u.pathname).toBe('https://wa.me/2348031234567'); expect(u.searchParams.get('text')).toBe(renderMessage(lead(), 2, none));
  });
});

describe('the follow-ups: a tip for the kind of shop, then one word to reply', () => {
  const retail = (code: string) => ({ ...lead(), code, search_query: 'pharmacies in Ibadan', category: 'Pharmacy' }) as Lead;
  const orders = (code: string) => ({ ...lead(), code, search_query: 'fashion designers in Ibadan', category: 'Tailor' }) as Lead;
  const codes = ['k7m2p9xa', 'abcdefgh', 'mnpqrstu', 'wxyz2345', 'cdefghjk', 'pqrstuvw', 'efghjkmn', 'qrstuvwx'];
  it('step 2 (the ONE follow-up) is signed by Joy, offers the 50-second video by reply (no link to someone who has not answered), then the YES line and the STOP line', () => {
    const m = renderMessage(retail('k7m2p9xa'), 2, none);
    expect(m).toMatch(/^(Good morning|Hello) Ade Pharmacy, Joy from Unbarmore again\. No pressure\./); expect(m).toContain('Reply VIDEO and I will send it.');
    expect(m).toContain('Reply YES and I will send the 2-minute link. It is free for 14 days.'); expect(m.endsWith(OPT_OUT_LINE)).toBe(true);
    expect(m).not.toMatch(/https?:|www\.|\.com/i);
    expect(renderMessage(retail('k7m2p9xa'), 2, { ...none, senderName: 'Tola' })).toContain('Tola from Unbarmore again');
    expect(renderMessage(orders('k7m2p9xa'), 2, none)).toContain('Reply VIDEO');
  });
  it('every offer says only what Unbarmore does today, and the follow-ups carry no old claims, link, emoji, money figure or deadline', () => {
    for (const t of [...TIPS.retail, ...TIPS.orders]) { expect(t.offer).toMatch(/^Unbarmore (can also check|warns you|keeps that list|makes the receipt|reminds you|makes a clean PDF)/); expect(t.tip + t.offer).not.toMatch(/guarantee|never again|100%|stops? (all )?fraud|\d{2,} (owners|businesses|shops)/i); }
    for (const c of codes) for (const step of [2, 3] as const) for (const l of [retail(c), orders(c)]) {
      const m = renderMessage(l, step, none);
      expect(m).not.toMatch(/onboarding 1,000|silent cash leaks|cross .* off the list|https?:|www\.|₦/i); expect(m).not.toMatch(/[^\x09\x0A\x20-\x7E]/); expect(m).toContain(OPT_OUT_LINE);
    }
  });
  it('step 3 is a short last message with one question and one word to reply, and it can be signed off with a deadline only when one is set', () => {
    const m = renderMessage(retail('k7m2p9xa'), 3, none);
    expect(m).toMatch(/This is my last message, so I won't clog your DM\./); expect(m).toContain('Would a free 14-day test of Unbarmore be useful for Ade Pharmacy? Reply YES and I will send the link.'); expect(m.length).toBeLessThan(260);
    expect((m.match(/\?/g) ?? []).length).toBe(1);
  });
});

describe('the Ghost Money video in outreach (2 Jan 2027)', () => {
  const retail = (code: string) => ({ ...lead(), code, search_query: 'pharmacies in Ibadan', category: 'Pharmacy' }) as Lead;
  it('VIDEO is understood as an answer, and the answer carries the video page (with their code) and then the setup link', async () => {
    const { parseReplyKey, replyText } = await import('../outreach/replies.js');
    expect(parseReplyKey('video')).toBe('video'); expect(parseReplyKey('VIDEO')).toBe('video');
    const l = retail('k7m2p9xa');
    const t = replyText('video', l, '2348000000000');
    expect(t).toContain('https://unbarmore.com/ghost?c=k7m2p9xa'); expect(t).toMatch(/free for 14 days, no card: https:\/\/wa\.me\/2348000000000/);
    expect(t.indexOf('unbarmore.com/ghost')).toBeLessThan(t.indexOf('wa.me'));
  });
  it('a shop that picked ONE trouble also gets the video before the setup link', async () => {
    const { replyText } = await import('../outreach/replies.js');
    const t = replyText('profit', retail('k7m2p9xa'), '2348000000000');
    expect(t).toContain('See what it does in 50 seconds: https://unbarmore.com/ghost?c=k7m2p9xa'); expect(t).toContain('Takes 2 minutes');
  });
});
