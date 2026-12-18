/**
 * Composer names for the library's Composer sort: filed by surname, so "Ludwig van
 * Beethoven" sits under B, and one group for the ways the same person gets written
 * ("J.S. Bach", "Johann Sebastian Bach", "Bach, J. S.").
 */

// Lower-case words that belong to a surname but aren't filed under: van Beethoven → B.
const PARTICLES = new Set([
  'van', 'von', 'de', 'di', 'da', 'du', 'del', 'della', 'delle', 'dei', 'degli', 'der',
  'den', 'des', 'dos', 'das', 'do', 'le', 'la', 'ten', 'ter', 'zu', 'af', 'av',
]);
const SUFFIX = /^(?:jr|sr|ii|iii|iv)\.?$/i;
// Not a person's name, so kept as written: "Traditional Irish" stays under T.
const AS_WRITTEN = /^(?:traditional|trad\.?|anonymous|anon\.?|unknown|various|folk)$/i;
// Scripts written without a surname-last order to rely on.
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
// More than one person: "Bach/Busoni", "Rodgers & Hammerstein", "Bach arr. Busoni".
const SEVERAL = /\s*(?:[/;&+]|\b(?:and|feat|arr|with)\b\.?)\s*/i;

export const UNKNOWN_COMPOSER = 'Unknown Composer';

interface ParsedName {
  /** Surname first, accents and case folded: "beethoven ludwig". */
  sortKey: string;
  /** The surname as written, without van/von/de: "Beethoven". */
  surname: string;
  /** Folded surname and suffix: people sharing it may be the same person. */
  family: string;
  /** First letters of the given names: "js" for both "J.S." and "Johann Sebastian". */
  initials: string;
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function lettersOnly(text: string): string {
  return fold(text).replace(/[^\p{L}\p{N}]+/gu, '');
}

function asWritten(name: string): ParsedName {
  return { sortKey: fold(name), surname: name, family: `=${fold(name)}`, initials: '' };
}

function parsePerson(raw: string): ParsedName {
  const name = raw.replace(/\s+/g, ' ').trim();
  const words = name.split(' ');
  if (CJK.test(name) || AS_WRITTEN.test(words[0])) return asWritten(name);
  // A band, not a person: a word in capitals among ordinary ones ("Official HIGE
  // DANdism"). Initials like "CPE" are too short to count, and a name typed all in
  // capitals still files by surname.
  const shouting = (w: string) => /^\p{Lu}{4,}$/u.test(w);
  if (words.some(shouting) && !words.every((w) => shouting(w) || !/\p{L}/u.test(w))) {
    return asWritten(name);
  }

  let surnamePart: string;
  let given: string;
  let suffix = '';
  const comma = name.indexOf(',');
  const afterComma = comma >= 0 ? name.slice(comma + 1).replace(/,/g, ' ').trim() : '';
  if (comma >= 0 && afterComma && !SUFFIX.test(afterComma)) {
    // "Bach, Johann Sebastian" / "Beethoven, Ludwig van" / "Strauss, Johann II"
    surnamePart = name.slice(0, comma).trim();
    const givenTokens = afterComma.split(' ');
    while (givenTokens.length > 1 && SUFFIX.test(givenTokens[givenTokens.length - 1])) {
      suffix = `${givenTokens.pop()} ${suffix}`.trim();
    }
    while (givenTokens.length > 0 && PARTICLES.has(fold(givenTokens[givenTokens.length - 1]))) {
      givenTokens.pop();
    }
    given = givenTokens.join(' ');
  } else {
    // "Johann Sebastian Bach" / "Ludwig van Beethoven" / "John Williams, Jr."
    if (comma >= 0) suffix = afterComma;
    const tokens = (comma >= 0 ? name.slice(0, comma) : name).trim().split(' ');
    while (tokens.length > 1 && SUFFIX.test(tokens[tokens.length - 1])) {
      suffix = `${tokens.pop()} ${suffix}`.trim();
    }
    let start = tokens.length - 1;
    while (start > 0 && PARTICLES.has(fold(tokens[start - 1]))) start--;
    surnamePart = tokens.slice(start).join(' ');
    given = tokens.slice(0, start).join(' ');
  }

  // File under the surname itself: "van Beethoven" → Beethoven, "d'Indy" → Indy.
  const surnameTokens = surnamePart.split(' ').filter(Boolean);
  while (surnameTokens.length > 1 && PARTICLES.has(fold(surnameTokens[0]))) surnameTokens.shift();
  let surname = surnameTokens.join(' ');
  const apostrophe = surname.match(/^d['’](.+)$/i);
  if (apostrophe) surname = apostrophe[1];
  if (!lettersOnly(surname)) return asWritten(name);

  const initials = given
    .split(/[\s.\-‐–]+/)
    .map((part) => lettersOnly(part).charAt(0))
    .join('');
  const givenKey = fold(given).replace(/[.\s]+/g, ' ').trim();
  return {
    sortKey: `${fold(surname)} ${givenKey} ${fold(suffix)}`.replace(/\s+/g, ' ').trim(),
    surname,
    family: `${lettersOnly(surname)}|${lettersOnly(suffix)}`,
    initials,
  };
}

/** How a composer field files: the first person named decides. */
export function parseComposer(raw: string): ParsedName | null {
  // Life dates and notes: "Bach, Johann Sebastian (1685–1750)"
  const name =
    raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || raw.replace(/[()]/g, '').trim();
  if (!name) return null;
  const parts = name.split(SEVERAL).filter((p) => p.trim());
  if (parts.length > 1) {
    const lead = parsePerson(parts[0]);
    // Collaborations aren't merged into the first person's group.
    return {
      sortKey: `${lead.sortKey} ${fold(parts.slice(1).join(' '))}`,
      surname: lead.surname,
      family: `=${fold(name)}`,
      initials: '',
    };
  }
  return parsePerson(name);
}

export interface ComposerGroup {
  /** The same for every score by this person. '' for scores with no composer. */
  key: string;
  /** Heading: the way the library most often writes the name. */
  label: string;
  /** Surname, for the overview rail. */
  surname: string;
  sortKey: string;
}

const UNKNOWN_GROUP: ComposerGroup = {
  key: '',
  label: UNKNOWN_COMPOSER,
  surname: UNKNOWN_COMPOSER,
  sortKey: '',
};

/**
 * Groups the library's composers by person. Names agree when the surnames match and one
 * set of initials begins the other: "Bach" and "J. Bach" join "Johann Sebastian Bach",
 * unless there is also a C.P.E. Bach and it can't be told which one is meant.
 */
export function groupComposers(
  scores: { id: string; composer: string }[],
): Map<string, ComposerGroup> {
  interface Person {
    id: string;
    name: ParsedName;
    forms: Map<string, number>;
    into: Person | null;
  }
  const people = new Map<string, Person>();
  const personOf = new Map<string, Person>();
  const parsed = new Map<string, ParsedName | null>();
  for (const score of scores) {
    const written = score.composer.replace(/\s+/g, ' ').trim();
    if (!parsed.has(written)) parsed.set(written, written ? parseComposer(written) : null);
    const name = parsed.get(written)!;
    if (!name) continue;
    const id = `${name.family}|${name.initials}`;
    let person = people.get(id);
    if (!person) {
      person = { id, name, forms: new Map(), into: null };
      people.set(id, person);
    }
    person.forms.set(written, (person.forms.get(written) ?? 0) + 1);
    personOf.set(score.id, person);
  }

  const families = new Map<string, Person[]>();
  for (const person of people.values()) {
    const list = families.get(person.name.family) ?? [];
    list.push(person);
    families.set(person.name.family, list);
  }
  for (const family of families.values()) {
    for (const person of family) {
      const fuller = family.filter(
        (o) =>
          o.name.initials.length > person.name.initials.length &&
          o.name.initials.startsWith(person.name.initials),
      );
      // Only the fullest names count: "W." and "Wolfgang Amadeus" are one choice.
      const fullest = fuller.filter(
        (o) =>
          !fuller.some(
            (p) => p !== o && p.name.initials.startsWith(o.name.initials),
          ),
      );
      if (fullest.length === 1) person.into = fullest[0];
    }
  }
  const root = (p: Person) => {
    while (p.into) p = p.into;
    return p;
  };

  const forms = new Map<Person, Map<string, number>>();
  for (const person of people.values()) {
    const r = root(person);
    const merged = forms.get(r) ?? new Map<string, number>();
    for (const [form, n] of person.forms) merged.set(form, (merged.get(form) ?? 0) + n);
    forms.set(r, merged);
  }
  const groups = new Map<Person, ComposerGroup>();
  for (const [r, counts] of forms) {
    // The most used spelling; on a tie, the one written naturally ("Johann Sebastian
    // Bach", not "Bach, Johann Sebastian (1685–1750)"), then the fullest, accents and all.
    const awkward = (form: string) => (/[(,]/.test(form) ? 1 : 0);
    const label = [...counts].sort(
      ([a, na], [b, nb]) =>
        nb - na ||
        awkward(a) - awkward(b) ||
        b.normalize('NFD').length - a.normalize('NFD').length ||
        a.localeCompare(b),
    )[0][0];
    const surname = parsed.get(label)?.surname ?? r.name.surname;
    groups.set(r, { key: r.id, label, surname, sortKey: r.name.sortKey });
  }

  const result = new Map<string, ComposerGroup>();
  for (const score of scores) {
    const person = personOf.get(score.id);
    result.set(score.id, person ? groups.get(root(person))! : UNKNOWN_GROUP);
  }
  return result;
}
