# Room tabs and sections (guest houses, lodges, restaurants)

A tab is one running bill per guest ("Room 4"). It holds a deposit and the charges, and is settled at checkout. **Off for every shop** until an admin switches it on for one.

## Switch on / off (admin, from the admin phone)
- `TABS ON 08012345678` (the owner's number) · `TABS OFF 08012345678`
- Needs migration 046 (Supabase SQL editor). Nothing changes for any other shop.

## What the front desk and owner type (or say in a voice note)
| Do this | Type |
|---|---|
| Open a room | `OPEN ROOM 4 Mr Okon 3 nights 30k a night deposit 50k transfer` |
| Add food or drinks | `ROOM 4 ordered 2 jollof 6k` (`1500 each` for a unit price) |
| More deposit | `ROOM 4 deposit 20k cash` |
| See one bill / all rooms | `ROOM 4` · `TABS` |
| Check out | `ROOM 4 CHECKOUT` then tap Transfer / Cash / POS. Guest pays later: `ROOM 4 CHECKOUT OWES` |
| Name the guest | `ROOM 4 NAME Mr Okon` |
| Cancel a room bill (owner only) | `CANCEL ROOM 4` |
| Money by section (owner only) | `SECTIONS` · `SECTIONS WEEK` · `SECTIONS MONTH` |

Voice notes go through the same actions (the AI router's TAB intent, only for shops with tabs on).

## Rules
- Nothing reaches the money books until checkout. A deposit is held, not income; at checkout each charge becomes an ordinary sale carrying its section (Rooms, Food, Bar, Other), the tab and the room.
- What the guest paid (deposit plus paid now) is spread over the charges in order; the rest is the guest's debt (a guest name is then required). A deposit larger than the bill is never recorded as negative: the reply says what to hand back.
- Staff: open, add, deposit, look, check out (the owner is told each time). Only the owner cancels a tab or sees SECTIONS.
- One open tab per room per business (the database enforces it). Charges and deposits are insert-only, so two staff adding at once never overwrite each other.
- The accountant's Google Sheet gets two extra columns at the end: Section and Room.
- The owner's 7 AM note lists who should check out today, who is past their date, and what is on open tabs.

## Not included (on purpose)
Room availability, a booking calendar, online bookings, removing a single charge, a combined PDF stay bill, an accountant login. Discounts and refunds are not recorded.

## Rollback
`TABS OFF <number>` stops all room commands for that shop at once. Open tabs stay in the database. To remove everything, the migration only adds tables and columns: nothing existing was changed.
