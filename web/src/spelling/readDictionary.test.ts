import start from 'hunspell-wasm/wasm/hunspell.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeDictionary, dictionaryName, readDictionary } from './readDictionary'
import { Dictionary, Speller, type Engine } from './speller'
import type { Answer, Question } from './spelling.worker'

// Each letter as one byte, like in the older dictionaries.
const latin1 = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0)).buffer
const utf8 = (text: string) => new TextEncoder().encode(text).buffer

describe('the files', () => {
  it('stay as they are when they are UTF-8', () => {
    const rules = 'SET UTF-8\nTRY éa\n'
    for (const mark of ['', '\uFEFF'])
      expect(decodeDictionary(utf8(mark + rules), utf8(mark + '1\nété'))).toEqual({ rules, words: '1\nété' })
  })
  it('become UTF-8, and keep rules with the name of any letter', async () => {
    const rules = 'SET ISO8859-1\r\nSFX é Y 1\r\nSFX é 0 s .\r\n'
    const engine = await (start as () => Promise<Engine>)()
    for (const old of [rules, rules.replace(/^SET.*\n/, '')]) {
      const { isRight } = new Speller([
        new Dictionary(engine, decodeDictionary(latin1(old), latin1('1\r\nété/é'))),
      ])
      expect(['été', 'étés', 'étéé'].map(isRight)).toEqual([true, true, false])
    }
    // "слово" in the encoding of older Ukrainian ones.
    const words = Uint8Array.from([0x31, 0x0a, 0xd3, 0xcc, 0xcf, 0xd7, 0xcf]).buffer
    expect(decodeDictionary(latin1('SET KOI8-U'), words).words).toBe('1\nслово')
    expect(() => decodeDictionary(latin1('SET ISCII-DEVANAGARI'), words)).toThrow('ISCII-DEVANAGARI')
  })
})

it('names a dictionary after its language', () => {
  const names = {
    'de_DE_frami.dic': 'German',
    'uk_UA.dic': 'Ukrainian',
    'pt-PT.dic': 'Portuguese (Portugal)',
    'sr-Latn.dic': 'Serbian (Latin)',
    'it.dic': 'Italian',
    'Medical terms.dic': 'Medical terms',
    'index.dic': '',
  }
  for (const [file, name] of Object.entries(names)) expect(dictionaryName(file, '')).toBe(name)
  expect(dictionaryName('index.dic', 'SET UTF-8\nLANG hu_HU\n')).toBe('Hungarian')
})

describe('reading what was chosen', () => {
  // Stands in for the worker. It knows every word but "hyphen".
  class FakeWorker {
    static broken = false
    onmessage?: (event: { data: Answer }) => void
    terminate() {}
    postMessage(question: Question) {
      if (!('words' in question)) return
      const { words } = question
      const data = FakeWorker.broken
        ? { error: 'out of memory' }
        : { words, wrong: words.filter((word) => word === 'hyphen') }
      queueMicrotask(() => this.onmessage?.({ data }))
    }
  }
  beforeEach(() => vi.stubGlobal('Worker', FakeWorker))
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeWorker.broken = false
  })
  const aff = new File(['SET UTF-8\n'], 'de_DE.aff')
  const dic = (text: string) => new File([text], 'de_DE.dic')

  it('gives the files with a name', async () => {
    expect(await readDictionary([dic('1\nMinze'), aff])).toEqual({
      name: 'German',
      files: { rules: 'SET UTF-8\n', words: '1\nMinze' },
    })
  })
  it('needs both files of one dictionary', async () => {
    for (const files of [[aff], [dic('1\nMinze')], [aff, aff, dic('1\nMinze')], [new File([], 'a.txt')]])
      await expect(readDictionary(files)).rejects.toThrow('Choose the two files')
  })
  it('turns down what does not work', async () => {
    const problem = 'can’t check the spelling'
    await expect(readDictionary([aff, dic('UTF-8\n.a1b')])).rejects.toThrow(problem)
    await expect(readDictionary([aff, dic('1\nhyphen')])).rejects.toThrow(problem)
    await expect(readDictionary([aff, dic('0\n')])).rejects.toThrow(problem)
    FakeWorker.broken = true
    await expect(readDictionary([aff, dic('1\nMinze')])).rejects.toThrow(problem)
  })
})
