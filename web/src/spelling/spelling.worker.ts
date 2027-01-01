import start from 'hunspell-wasm/wasm/hunspell.js'
import program from 'hunspell-wasm/wasm/hunspell.wasm?url'
import type { DictionaryFiles } from '../api'
import { errorMessage } from '../lib/errors'
import { dictionaryFiles, type Language } from './dictionaries'
import { Dictionary, Speller, type Engine } from './speller'

// A worker has a policy of its own, and the server sends one that lets this worker run WebAssembly.
// It knows the worker by the name of this file, see serveApp in internal/server/server.go.

/**
 * One message has the dictionaries: the names of Folio's own, and the files of the others. The
 * rest are words to check, or one to correct. They wait for the dictionaries.
 */
export type Question =
  { dictionaries: (Language | DictionaryFiles)[] } | { words: string[] } | { correct: string }
export type Answer =
  { words: string[]; wrong: string[] } | { correct: string; suggestions: string[] } | { error: string }

// The package has no types for the options.
type Start = (options: { locateFile: () => string }) => Promise<Engine>

const answer = (message: Answer) => self.postMessage(message)

async function read(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not load a dictionary (${response.status})`)
  return response.text()
}

async function load(sources: (Language | DictionaryFiles)[]) {
  const engine = await (start as Start)({ locateFile: () => program })
  // One after the other, so that only one is in memory as text.
  const dictionaries = []
  for (const source of sources) {
    if (typeof source === 'string') {
      const [rules, words] = await Promise.all(dictionaryFiles(source).map(read))
      dictionaries.push(new Dictionary(engine, { rules, words }, true))
    } else dictionaries.push(new Dictionary(engine, source))
  }
  return new Speller(dictionaries)
}

let ready: (speller: Speller) => void
const speller = new Promise<Speller>((resolve) => (ready = resolve))
self.onmessage = async ({ data }: MessageEvent<Question>) => {
  try {
    if ('dictionaries' in data) return ready(await load(data.dictionaries))
    const { isRight, suggest } = await speller
    if ('words' in data) answer({ words: data.words, wrong: data.words.filter((word) => !isRight(word)) })
    else answer({ correct: data.correct, suggestions: suggest(data.correct) })
  } catch (error) {
    answer({ error: errorMessage(error) })
  }
}
