const CANONICAL_NATURAL_LANGUAGES = new Map([
  ['english', 'English'],
  ['en', 'English'],
  ['mandarin', 'Mandarin Chinese'],
  ['mandarin chinese', 'Mandarin Chinese'],
  ['chinese', 'Mandarin Chinese'],
  ['zh', 'Mandarin Chinese'],
  ['hindi', 'Hindi'],
  ['hi', 'Hindi'],
  ['spanish', 'Spanish'],
  ['es', 'Spanish'],
  ['arabic', 'Modern Standard Arabic'],
  ['modern standard arabic', 'Modern Standard Arabic'],
  ['ar', 'Modern Standard Arabic'],
  ['french', 'French'],
  ['fr', 'French'],
  ['bengali', 'Bengali'],
  ['bn', 'Bengali'],
  ['portuguese', 'Portuguese'],
  ['pt', 'Portuguese'],
  ['russian', 'Russian'],
  ['ru', 'Russian'],
  ['urdu', 'Urdu'],
  ['ur', 'Urdu'],
]);

/** Returns the canonical name for a supported natural-language name or alias. */
export function canonicalNaturalLanguage(language) {
  return CANONICAL_NATURAL_LANGUAGES.get(String(language).toLowerCase());
}
