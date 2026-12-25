import { Hunspell } from 'hunspell-wasm'
import type { DictionaryFiles } from '../api'
import { someWords } from './someWords'

export type Engine = ConstructorParameters<typeof Hunspell>[0]

// The scripts that dictionaries of Hunspell are around for.
const scripts =
  'Latn Cyrl Grek Arab Hebr Armn Geor Deva Beng Guru Gujr Orya Taml Telu Knda Mlym Sinh Thai Laoo Khmr Mymr Tibt Ethi Hang Mong Syrc Thaa'
    .split(' ')
    .map((script) => new RegExp(`\\p{Script=${script}}`, 'u'))

export class Dictionary {
  private readonly hunspell: Hunspell
  private readonly scripts: RegExp[]

  constructor(
    engine: Engine,
    { rules, words }: DictionaryFiles,
    private readonly english = false,
  ) {
    this.hunspell = new Hunspell(engine, rules, words)
    // A few words from elsewhere, such as names, don't count.
    const some = someWords(words, 500)
    this.scripts = scripts.filter(
      (script) => some.filter((word) => script.test(word)).length > some.length / 10,
    )
  }

  /** Whether it has something to say about a word. An English one has not about Cyrillic. */
  reads = (word: string) => this.scripts.some((script) => script.test(word))

  has(word: string) {
    // Not every dictionary knows both apostrophes.
    const forms = [word, word.replace(/[’ʼ]/g, "'")]
    // English takes its accents or leaves them: naïve, café.
    if (this.english) forms.push(word.normalize('NFD').replace(/\p{M}/gu, ''))
    return [...new Set(forms)].some((form) => this.hunspell.testSpelling(form))
  }

  suggest = (word: string) => this.hunspell.getSpellingSuggestions(word)
}

const most = 5

/** Checks words with the dictionaries of all chosen languages. */
export class Speller {
  constructor(private readonly dictionaries: Dictionary[]) {}

  private for(word: string) {
    return this.dictionaries.filter((dictionary) => dictionary.reads(word))
  }

  /** Whether one of the languages has the word, or none is written with its letters. */
  isRight = (word: string) => {
    const dictionaries = this.for(word)
    return !dictionaries.length || dictionaries.some((dictionary) => dictionary.has(word))
  }

  /** What was probably meant, the best first. The languages take turns. */
  suggest = (word: string) => {
    const lists = this.for(word).map((dictionary) => dictionary.suggest(word))
    const longest = Math.max(0, ...lists.map((list) => list.length))
    const turns = Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? []))
    return [...new Set(turns.flat())].slice(0, most)
  }
}
