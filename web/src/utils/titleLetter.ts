import { normalizeForSearch } from '../services/scoreDetails';

// As titles are sorted (the language of the device), but blind to accents and case.
let sameLetter: Intl.Collator | null = null;
const known = new Map<string, string>();

/**
 * The letter a title is found under in the A–Z order: "Étude" under E, "Ærø" under A, and
 * numbers and signs under "#". Where a language files a letter by itself (Ö after Z in
 * Swedish), so does this: it goes by the same rules as the sorting.
 */
export function titleLetter(title: string): string {
  const [first = ''] = title.trim().slice(0, 4).normalize('NFC');
  let letter = known.get(first);
  if (letter === undefined) {
    letter = '#';
    // (Han characters have no order by letter to speak of.)
    if (/\p{L}/u.test(first) && !/\p{Script=Han}/u.test(first)) {
      sameLetter ??= new Intl.Collator(undefined, { sensitivity: 'base' });
      const plain = normalizeForSearch(first);
      letter = (sameLetter.compare(first, plain) === 0 ? plain[0] : first).toUpperCase();
    }
    known.set(first, letter);
  }
  return letter;
}
