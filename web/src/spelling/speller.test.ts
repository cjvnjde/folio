import { Hunspell } from 'hunspell-wasm'
import start from 'hunspell-wasm/wasm/hunspell.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { dictionaryFiles, languages, usualLanguages, type Language } from './dictionaries'
import { Speller } from './speller'

const engine: Promise<ConstructorParameters<typeof Hunspell>[0]> = (start as () => Promise<never>)()
const files = import.meta.glob<string>('/node_modules/dictionary-*/index.{aff,dic}', {
  query: '?raw',
  import: 'default',
})
async function speller(...languages: Language[]) {
  const hunspell = await engine
  const open = async (language: Language) => {
    const [rules, words] = dictionaryFiles(language).map((file) => files[file.split('?')[0]]())
    return { language, hunspell: new Hunspell(hunspell, await rules, await words) }
  }
  return new Speller(await Promise.all(languages.map(open)))
}

describe('the check', () => {
  let english: Speller, both: Speller
  beforeAll(async () => {
    english = await speller('en')
    both = await speller('en', 'es')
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
  it('leaves words alone that are written with other letters', () => {
    expect(wrong(english, 'привет превет 你好 γειά')).toEqual([])
  })
  it('takes a word that one of the languages has', () => {
    expect(wrong(english, 'because también')).toEqual(['también'])
    expect(wrong(both, 'because también becuse tambiénn')).toEqual(['becuse', 'tambiénn'])
  })
  it('offers a few corrections from all languages', () => {
    expect(both.suggest('becuse')[0]).toBe('because')
    expect(both.suggest('mañanna')).toContain('mañana')
    expect(both.suggest('wrld').length).toBeLessThanOrEqual(5)
    expect(both.suggest('你号')).toEqual([])
  })
})

it('has a dictionary that works for every language in the settings', async () => {
  const samples: Record<Language, [right: string, wrong: string]> = {
    en: ['color', 'colour'],
    'en-gb': ['colour', 'color'],
    nl: ['fiets', 'fietz'],
    fr: ['l’école', 'écolle'],
    pl: ['źdźbło', 'zdzblo'],
    pt: ['ação', 'açao'],
    'pt-pt': ['autocarro', 'autocaro'],
    es: ['mañana', 'mañanna'],
  }
  for (const { value } of languages) {
    const { isRight } = await speller(value)
    expect([value, ...samples[value].map(isRight)]).toEqual([value, true, false])
  }
})

describe('the languages without a choice', () => {
  it('are the ones of the browser', () => {
    expect(usualLanguages(['en-US', 'en'])).toEqual(['en'])
    expect(usualLanguages(['fr-CA', 'en-GB', 'es'])).toEqual(['fr', 'en-gb', 'es'])
    expect(usualLanguages(['pt-BR', 'pt-PT'])).toEqual(['pt', 'pt-pt'])
  })
  it('leave out a script that also has a language without a dictionary', () => {
    expect(usualLanguages(['en-US', 'fi'])).toEqual([])
    expect(usualLanguages(['en-US', 'uk'])).toEqual(['en'])
  })
})
