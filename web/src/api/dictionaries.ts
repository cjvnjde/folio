import { json, limited, sending } from './http'
import type { Dictionary, DictionaryFiles, NewDictionary } from './wire/server'
import type { Ack } from './wire/shared'

const all = '/api/dictionaries'
const one = (id: string) => `${all}/${encodeURIComponent(id)}`

/** The dictionaries that the owner uploaded, without their files. */
export function getDictionaries() {
  return json<Dictionary[]>(all, { signal: limited() })
}

/** The files of a dictionary. They are always the same for an ID. */
export function getDictionary(id: string) {
  return json<DictionaryFiles>(one(id), { signal: limited() })
}

export function addDictionary(dictionary: NewDictionary) {
  const { rules, words } = dictionary
  // Most letters have one or two bytes.
  return json<Dictionary>(all, sending('POST', dictionary, limited(undefined, 2 * (rules + words).length)))
}

export function removeDictionary(id: string) {
  return json<Ack>(one(id), { method: 'DELETE', signal: limited() })
}
