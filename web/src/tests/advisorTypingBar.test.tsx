/** The advisor's typing box must be easy to see. (The floating buttons that used to cover it are gone: recording lives in the bottom bar now.) */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import Chat from '@/components/Chat';

describe('the advisor typing bar', () => {
  const html = renderToStaticMarkup(<Chat name="Ada Fabrics" initial={[]} tier="starter_5k" bot="2348000000000" freeLeft={null} freeLimit={3} prefill="" />);
  it('has a clear label and prompt, a visible border and a Send button with a word on it, not only an icon', () => {
    expect(html).toContain('placeholder="Type your question here…"'); expect(html).toContain('aria-label="Type your question for the advisor"');
    expect(html).toContain('border-2 border-slate-300'); expect(html).toContain('min-h-12'); expect(html).toMatch(/<button[^>]*>.*Send<\/button>/s);
  });
  it('a shop that used up its free chats is told to upgrade in the same box', () => {
    const h = renderToStaticMarkup(<Chat name="Ada" initial={[]} tier="free_limited" bot="2348000000000" freeLeft={0} freeLimit={3} prefill="" />);
    expect(h).toContain('Upgrade to keep chatting'); expect(h).toContain('disabled');
  });
});
