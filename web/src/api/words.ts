import { json, limited, sending } from './http'
import type { Words, WordsChange } from './wire/server'

/** The words that the owner added to the dictionary. */
export function getWords(signal?: AbortSignal) {
  return json<Words>('/api/words', { signal: limited(signal) })
}

/** Adds and removes some of them, and gives all that are there then. */
export function changeWords(change: WordsChange) {
  return json<Words>('/api/words', sending('POST', change, limited()))
}
