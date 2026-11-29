import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { describeCredentials, parseCloudCredentials, repairPrivateKey } from '../services/ttsService.js';

// A fake key: same shape as a real one, not a real secret.
const BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'.repeat(8);
const lines = BODY.match(/.{1,64}/g)!.join('\n');
const PEM = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
const sa = { type: 'service_account', project_id: 'proj-123', private_key_id: 'abc', private_key: PEM, client_email: 'tts@proj-123.iam.gserviceaccount.com', client_id: '1' };
const good = (c: ReturnType<typeof parseCloudCredentials>) => {
  expect(c?.client_email).toBe(sa.client_email); expect(c?.project_id).toBe('proj-123');
  expect(c?.private_key).toMatch(/^-----BEGIN PRIVATE KEY-----\n/); expect(c?.private_key).toMatch(/\n-----END PRIVATE KEY-----\n$/);
  expect(c?.private_key.replace(/-----[A-Z ]+-----|\s/g, '')).toBe(BODY);
};

describe('Google voice key: readable however a settings box mangled it', () => {
  it('the file exactly as downloaded', () => good(parseCloudCredentials(JSON.stringify(sa, null, 2))));
  it('one line of JSON', () => good(parseCloudCredentials(JSON.stringify(sa))));
  it('base64 of the file', () => good(parseCloudCredentials(Buffer.from(JSON.stringify(sa)).toString('base64'))));
  it('real line breaks inside the key (the usual damage: invalid JSON)', () => {
    const broken = `{"type":"service_account","project_id":"proj-123","private_key":"${PEM}","client_email":"${sa.client_email}"}`;
    expect(() => JSON.parse(broken)).toThrow();
    good(parseCloudCredentials(broken));
  });
  it('the \\n written out as backslash-backslash-n', () => {
    const doubled = JSON.stringify(sa).replace(/\\n/g, '\\\\n');
    good(parseCloudCredentials(doubled));
  });
  it('the whole value wrapped in quotes', () => good(parseCloudCredentials(JSON.stringify(JSON.stringify(sa)))));
  it('spaces instead of line breaks in the key', () => {
    good(parseCloudCredentials(JSON.stringify({ ...sa, private_key: PEM.replace(/\n/g, ' ') })));
  });
  it('still refuses things that are not a service-account key', () => {
    for (const bad of [undefined, '', '   ', 'not json', '{"a":1}', Buffer.from('{"x":1}').toString('base64'), '{"client_email":"a@b.c"}', JSON.stringify({ ...sa, private_key: 'nope' })])
      expect(parseCloudCredentials(bad as never)).toBeNull();
  });
  it('repairPrivateKey needs a real key body', () => {
    expect(repairPrivateKey('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----')).toBeNull();
    expect(repairPrivateKey(PEM)).toBe(PEM);
  });
  it('the diagnostic describes the value without revealing any of it', () => {
    const d = describeCredentials(JSON.stringify(sa));
    expect(d).toMatch(/valid JSON: yes/); expect(d).toMatch(/has client_email: yes/); expect(d).toMatch(/has private_key: yes/);
    expect(d).not.toContain(BODY.slice(0, 20)); expect(d).not.toContain(sa.client_email);
    expect(describeCredentials('{"client_id":"x"}')).toMatch(/has client_email: no/);
  });
});
