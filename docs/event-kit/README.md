# LCCI event kit (Tue 15 Dec 2026, 10am, Ikeja)

## What is ready
| File / command | What it is |
|---|---|
| `brochure-block.png` | Print-ready block for the brochure: headline, 4 benefits, QR code, "WhatsApp the word LCCI", the number, "14 days free". Send this to LCCI for the brochure. |
| `qr-lcci.png` | The QR on its own (for a slide, a banner, a sticker). Scans open WhatsApp to the bot with "Hi, I am from the LCCI event #lcci" typed in. Decoded back in the sandbox and checked. **Scan it with a real phone once before printing.** |
| Typing **LCCI** | Anyone who WhatsApps the single word LCCI (no hashtag) to the bot number is counted as an LCCI signup and greeted "Great to meet you at the LCCI event". |
| Team command **EVENT** | Live results: signed up (and last 24h), started using it, paying, the newest 15 with what they sell, and the video line right now. `EVENT radio` works for any tag. |
| Team command **VIDEO SPEED** | Real render times and the line. |

## Brochure line (2 versions)
- Short: *Unbarmore: your business assistant on WhatsApp. Record sales by voice note, see who owes you, make flyers and sales videos. WhatsApp the word LCCI to +234 704 453 9190. 14 days free.*
- Even shorter: *Run your business from WhatsApp. Type LCCI to +234 704 453 9190.*

## If you get a speaking slot (about 90 seconds)
1. **The pain (20s):** "Raise your hand if you have ever lost money because you forgot who owes you, or could not say what you really made last month."
2. **The answer (30s):** "Unbarmore is your business assistant inside WhatsApp, the app you already use. Send a voice note: sold 2 lace for 40 thousand. It records it, shows what came in, and shows your profit once you tell it what your goods cost. It tells you who owes you and writes the reminder for you to send. Send a product photo and get a flyer and a sales video."
3. **The ask (20s):** "Take out your phone now. WhatsApp the word LCCI to 0704 453 9190. It is free for 14 days. No card."
4. **Do it live (20s):** Have one person type LCCI on stage, read the reply aloud.

## On the day
- Keep the QR visible on your phone screen and printed. Give people the *word*, not the number, to remember: **LCCI**.
- Expect a burst of signups in the first minutes. Each new person gets 4 quick questions (about a minute). Keep your phone with `EVENT` ready.
- **Videos:** free-trial users wait behind paying customers, and a render takes a few minutes. Tell people: "Your video arrives on WhatsApp in a few minutes, keep selling." Do not promise instant. If a lot of people ask at once the wait grows; the bot tells each person honestly how many are ahead.
- Watch `VIDEO SPEED` and Railway during the burst. Raising `VIDEO_CONCURRENCY` needs more memory first (about 600 MB per render): your decision, before the day, not during.

## After the event
- Same evening: send `EVENT`. People who signed up but have **not logged** anything are the ones to nudge (a personal message works best while they are still in the 24-hour window).
- Next morning: `EVENT` again. Compare signed up vs started using it. That ratio, not the signup count, is the real result.

## Honest limits
- Not tested with a real phone scan or on live WhatsApp from the sandbox.
- The number on the brochure block is +234 704 453 9190 (from the test recording and `docs/UNBARMORE_FOR_CLAUDE.md`): confirm it is the live number before printing.
- Every LCCI signup is a free trial: nobody pays on the day. The ask at the event is "try it free", and conversion comes in the 14 days after.
