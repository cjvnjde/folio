import start from 'hunspell-wasm/wasm/hunspell.js'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DictionaryFiles } from '../api'
import { dictionaryFiles, languages, languagesToCheck, usualLanguages, type Language } from './dictionaries'
import { Dictionary, Speller, type Engine } from './speller'

const engine = (start as () => Promise<Engine>)()
const files = import.meta.glob<string>('/node_modules/dictionary-*/index.{aff,dic}', {
  query: '?raw',
  import: 'default',
})
async function open(source: Language | DictionaryFiles) {
  if (typeof source !== 'string') return new Dictionary(await engine, source)
  const [rules, words] = dictionaryFiles(source).map((file) => files[file.split('?')[0]]())
  return new Dictionary(await engine, { rules: await rules, words: await words }, true)
}
const speller = async (...sources: (Language | DictionaryFiles)[]) =>
  new Speller(await Promise.all(sources.map(open)))

// Dictionaries as an owner uploads them.
const uploaded = (...words: string[]) => ({
  rules: 'SET UTF-8\nTRY аеинтоь\nSFX A Y 1\nSFX A 0 s .\n',
  words: [words.length, ...words].join('\n'),
})
const spanish = uploaded('mañana', 'también', 'casa/A')
const ukrainian = uploaded("м'ята", 'привіт', 'слово', 'Wi-Fi', ...Array.from('абвгдежзик', (a) => a + 'на'))

describe('the check', () => {
  let english: Speller, all: Speller
  beforeAll(async () => {
    english = await speller('en')
    all = await speller('en', spanish, ukrainian)
  })
  const wrong = (by: Speller, text: string) => text.split(' ').filter((word) => !by.isRight(word))

  it('knows the words of a language, with both apostrophes and with accents', () => {
    expect(wrong(english, "The naïve writer doesn't isn’t café well-known Monday's")).toEqual([])
    expect(wrong(english, 'mispeled wrld becuse dont naïvve')).toEqual([
      'mispeled',
      'wrld',
      'becuse',
      'dont',
      'naïvve',
    ])
  })
  it('leaves words alone that are written with other letters', async () => {
    expect(wrong(english, 'привіт превіт 你好 γειά')).toEqual([])
    // A single word in other letters is no reason to check them.
    expect(wrong(await speller(ukrainian), 'привіт превіт because becuse')).toEqual(['превіт'])
  })
  it('takes a word that one of the languages has', () => {
    expect(wrong(english, 'because también')).toEqual(['también'])
    expect(wrong(all, 'because también casas becuse tambiénn casass')).toEqual([
      'becuse',
      'tambiénn',
      'casass',
    ])
  })
  it('takes every apostrophe, also when the dictionary has only one', () => {
    expect(wrong(all, "м'ята м’ята мʼята м’ятта")).toEqual(['м’ятта'])
  })
  it('offers a few corrections from all languages', () => {
    expect(all.suggest('becuse')[0]).toBe('because')
    expect(all.suggest('превіт')).toEqual(['привіт'])
    expect(all.suggest('tambiénn')).toContain('también')
    expect(all.suggest('wrld').length).toBeLessThanOrEqual(5)
    expect(all.suggest('你号')).toEqual([])
  })
})

it('has a dictionary that works for every language that Folio brings along', async () => {
  const samples: Record<Language, [right: string, wrong: string]> = {
    en: ['color', 'colour'],
    'en-gb': ['colour', 'color'],
  }
  for (const { value } of languages) {
    const { isRight } = await speller(value)
    expect([value, ...samples[value].map(isRight)]).toEqual([value, true, false])
  }
})

describe('the languages without a choice', () => {
  it('are the ones of the browser', () => {
    expect(usualLanguages(['en-US', 'en'])).toEqual(['en'])
    expect(usualLanguages(['en-GB', 'en-US'])).toEqual(['en-gb', 'en'])
  })
  it('leave out a script that also has a language without a dictionary', () => {
    expect(usualLanguages(['en-US', 'fi'])).toEqual([])
    expect(usualLanguages(['en-US', 'uk'])).toEqual(['en'])
  })
})

it('checks only what is still there', () => {
  const own = [{ id: 'a1', name: 'German' }]
  expect(languagesToCheck(['en', 'fr', 'a1', 'b2'], own)).toEqual(['en', 'a1'])
  expect(languagesToCheck(['a1'])).toEqual([])
  expect(languagesToCheck([], own)).toEqual([])
})
