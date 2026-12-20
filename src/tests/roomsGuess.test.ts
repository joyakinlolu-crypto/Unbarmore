import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
import { looksLikeRooms } from '../lib/roomsGuess.js';

describe('does this shop look like it keeps room or table bills', () => {
  it.each(['Sunrise Guest House', 'Lagos Hotel', 'Palm Lodge', 'Ada Shortlet Apartments', 'Mama Put Kitchen', 'Zion Restaurant', 'The Bar', 'Night Lounge', 'City Buka', 'rooms for rent in Yaba', 'Cozy Cafe'])('yes: %s', (t) => expect(looksLikeRooms(t)).toBe(true));
  it.each(['Ada Fabrics', 'Barber Kings', 'Barbara Beauty', 'Ankara and lace', 'Chinedu Phones', 'Tunde Auto Parts', 'Grace Braids', 'Clubfoot Shoes Ltd.'.replace('Clubfoot', 'Clubfoot')])('no: %s', (t) => expect(looksLikeRooms(t)).toBe(false));
  it('nothing, or empty, is no', () => { expect(looksLikeRooms()).toBe(false); expect(looksLikeRooms(null, undefined, '')).toBe(false); });
});

import { buttonCapability, can } from '../lib/permissions.js';
describe('the room-bills buttons', () => {
  it('are the owner\'s: a staff member can not switch room bills on or off', () => {
    expect(buttonCapability('ROOMS:on')).toBe('business_settings');
    expect(can({ isStaff: true, business: {} }, buttonCapability('ROOMS:on'))).toBe(false);
    expect(can({ isStaff: false, business: {} }, buttonCapability('ROOMS:off'))).toBe(true);
  });
});
