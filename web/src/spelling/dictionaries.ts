// The languages that Folio can check. The dictionary of each is a package whose license lets
// Folio bring it along. A browser only loads the ones that are chosen.

const names = {
  en: 'English (US)',
  'en-gb': 'English (UK)',
  nl: 'Dutch',
  fr: 'French',
  pl: 'Polish',
  pt: 'Portuguese (Brazil)',
  'pt-pt': 'Portuguese (Portugal)',
  ru: 'Russian',
  es: 'Spanish',
}
/** A language by the name of its package, dictionary-…. */
export type Language = keyof typeof names

const all = Object.keys(names) as Language[]
export const languages = all.map((value) => ({ value, label: names[value] }))
export const isLanguage = (value: unknown): value is Language => all.some((language) => language === value)

const files = import.meta.glob<string>('/node_modules/dictionary-*/index.{aff,dic}', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})
/** Where the two files of a dictionary are: its rules and its words. */
export const dictionaryFiles = (language: Language) =>
  ['aff', 'dic'].map((type) => files[`/node_modules/dictionary-${language}/index.${type}`])

/** The script of a language, such as Latn. */
export const scriptOf = (language: string) => new Intl.Locale(language).maximize().script

/**
 * The languages of this browser that Folio can check. If one is missing, every word of it would
 * look wrong. Then its script is left out as a whole, and with it the languages that share it.
 */
export function usualLanguages(wanted: readonly string[] = navigator.languages) {
  const found = wanted.map((tag) => {
    const [exact, base] = [tag.toLowerCase(), tag.toLowerCase().split('-', 1)[0]]
    return { script: scriptOf(tag), language: [exact, base].find(isLanguage) }
  })
  const missing = new Set(found.flatMap(({ script, language }) => (language ? [] : script)))
  return [...new Set(found.flatMap(({ script, language }) => (missing.has(script) ? [] : (language ?? []))))]
}
