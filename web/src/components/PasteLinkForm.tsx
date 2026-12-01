/**
 * The iPhone home-screen app keeps its own cookies, separate from Safari, and cannot be opened by tapping a WhatsApp link.
 * So it needs a way to log in by pasting the link. It posts to the SAME /auth/verify as the normal link: same single-use, 15-minute token, nothing new.
 * Works without JavaScript on purpose.
 */
export default function PasteLinkForm() {
  return (
    <details className="mt-4 rounded-xl border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium text-slate-600">Using the app from your home screen?</summary>
      <form method="post" action="/auth/verify" className="mt-3 space-y-2">
        <p className="text-xs text-slate-500">Send <b>LOGIN</b> to us on WhatsApp, press and hold the link we send, tap <b>Copy</b>, then paste it here.</p>
        <textarea name="token" required rows={3} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="Paste your login link here"
          aria-label="Paste your login link"
          className="w-full rounded-xl border border-slate-200 px-3 py-2 text-base outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
        <button className="w-full rounded-xl bg-royal py-3 font-semibold text-white">Log me in</button>
      </form>
    </details>
  );
}
