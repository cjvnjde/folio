import type { Hunspell } from 'hunspell-wasm'
import { scriptOf, type Language } from './dictionaries'

export interface Dictionary {
  language: Language
  hunspell: Pick<Hunspell, 'testSpelling' | 'getSpellingSuggestions'>
}

// The letters of each script that a dictionary can have.
const letters: Record<string, RegExp> = { Latn: /\p{Script=Latin}/u, Cyrl: /\p{Script=Cyrillic}/u }
const most = 5

/** Checks words with the dictionaries of all chosen languages. */
export class Speller {
  constructor(private readonly dictionaries: Dictionary[]) {}

  // An English dictionary has nothing to say about a word in Cyrillic.
  private for(word: string) {
    return this.dictionaries.filter(({ language }) => letters[scriptOf(language)!].test(word))
  }

  /** Whether one of the languages has the word, or none is written with its letters. */
  isRight = (word: string) => {
    const dictionaries = this.for(word)
    return (
      !dictionaries.length ||
      dictionaries.some(
        ({ language, hunspell }) =>
          hunspell.testSpelling(word) ||
          // English takes its accents or leaves them: naïve, café.
          (language.startsWith('en') && hunspell.testSpelling(word.normalize('NFD').replace(/\p{M}/gu, ''))),
      )
    )
  }

  /** What was probably meant, the best first. The languages take turns. */
  suggest = (word: string) => {
    const lists = this.for(word).map(({ hunspell }) => hunspell.getSpellingSuggestions(word))
    const longest = Math.max(0, ...lists.map((list) => list.length))
    const turns = Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? []))
    return [...new Set(turns.flat())].slice(0, most)
  }
}
