/**
 * Does this shop look like one that keeps a running bill for each room or table (a guest house, hotel, lodge, shortlet, restaurant, bar, buka)?
 * Only used to decide whether to ASK. Nothing is switched on by a guess: the owner says yes.
 */
const WORDS = /\b(hotel|guest\s?house|guest\s?home|lodge|lodging|short\s?let|shortlet|apartments?|inn|resort|hostel|motel|airbnb|bnb|restaurant|restaurants|bar|lounge|club|eatery|canteen|buka|mama\s?put|cafe|café|bistro|pub|rooms?|chalets?)\b/i;
export const looksLikeRooms = (...texts: (string | null | undefined)[]): boolean => texts.some((t) => !!t && WORDS.test(t));
