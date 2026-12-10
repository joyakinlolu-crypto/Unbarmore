/** The rule: every AI intent declares how it avoids silently losing what the owner said. A new intent with no entry fails this test. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_INTENT_GUARDS } from '../lib/aiGuards.js';

vi_env();
function vi_env() {
  Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' });
}
const { BrainSchema } = await import('../services/geminiBrain.js');
const INTENTS = BrainSchema.shape.intent.options as readonly string[];

describe('every AI intent says how it avoids silently dropping what the owner said', () => {
  it('each intent the AI can return has a declared guard', () => {
    const missing = INTENTS.filter((i) => !AI_INTENT_GUARDS[i]);
    expect(missing, `Add ${missing.join(', ')} to AI_INTENT_GUARDS in src/lib/aiGuards.ts (and, if it turns words into records, add a drill).`).toEqual([]);
  });
  it('no guard is declared for an intent that does not exist (a typo or a removed feature)', () => {
    expect(Object.keys(AI_INTENT_GUARDS).filter((k) => !INTENTS.includes(k))).toEqual([]);
  });
  it('every entry gives a reason in plain words', () => { for (const [k, g] of Object.entries(AI_INTENT_GUARDS)) expect(g.why.length, k).toBeGreaterThan(15); });
  it('every intent that turns words into a list of records has a DRILL: a test that makes the AI drop something and checks the owner is told', () => {
    const tests = fs.readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.test.ts')).map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
    for (const [intent, g] of Object.entries(AI_INTENT_GUARDS)) if (g.kind === 'coverage') expect(tests, `no "// DRILL: ${intent}" test`).toContain(`// DRILL: ${intent}`);
  });
});
