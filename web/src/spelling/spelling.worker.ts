import { Hunspell } from 'hunspell-wasm'
import start from 'hunspell-wasm/wasm/hunspell.js'
import program from 'hunspell-wasm/wasm/hunspell.wasm?url'
import { errorMessage } from '../lib/errors'
import { dictionaryFiles, type Language } from './dictionaries'
import { Speller } from './speller'

// The server lets only this worker run WebAssembly. It knows the worker by the name of this
// file, see serveApp in internal/server/server.go.

/** The first message has the languages. After that come words to check, or one to correct. */
export type Question = { languages: Language[] } | { words: string[] } | { correct: string }
export type Answer =
  { words: string[]; wrong: string[] } | { correct: string; suggestions: string[] } | { error: string }

// The package has no types for the options.
type Start = (options: { locateFile: () => string }) => Promise<ConstructorParameters<typeof Hunspell>[0]>

const answer = (message: Answer) => self.postMessage(message)

async function read(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not load a dictionary (${response.status})`)
  return response.text()
}

async function load(languages: Language[]) {
  const engine = await (start as Start)({ locateFile: () => program })
  // One after the other, so that only one is in memory as text.
  const dictionaries = []
  for (const language of languages) {
    const [rules, words] = await Promise.all(dictionaryFiles(language).map(read))
    dictionaries.push({ language, hunspell: new Hunspell(engine, rules, words) })
  }
  return new Speller(dictionaries)
}

let speller: Promise<Speller>
self.onmessage = async ({ data }: MessageEvent<Question>) => {
  try {
    if ('languages' in data) {
      speller = load(data.languages)
      await speller
      return
    }
    const { isRight, suggest } = await speller
    if ('words' in data) answer({ words: data.words, wrong: data.words.filter((word) => !isRight(word)) })
    else answer({ correct: data.correct, suggestions: suggest(data.correct) })
  } catch (error) {
    answer({ error: errorMessage(error) })
  }
}
