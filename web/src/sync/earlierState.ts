import type { ServerSession } from '../api'
import { readStored, readStoredJSON, store, storedKeys } from '../lib/storage'

// Until the end of 2026, each browser had for itself how its owner left the app, under other
// keys. This moves what is still there to the place that all devices share.

type Keep = (key: string, value: unknown) => void

const object = (value: unknown) => (value && typeof value === 'object' ? value : {})
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Hands over what an earlier version of the app kept in this browser, and removes it there. */
export function bringOver({ vaultId, ownerId, deviceId }: Omit<ServerSession, 'trusted'>, keep: Keep) {
  const taken = (key: string) => {
    const value = readStored(key)
    if (value !== null) store(key, null)
    return value ?? undefined
  }
  const takenJSON = (key: string) => {
    const value = readStoredJSON(key)
    store(key, null)
    return value ?? undefined
  }
  const each = (prefix: string, take: (rest: string, key: string) => void) => {
    for (const key of storedKeys(prefix)) take(key.slice(prefix.length), key)
  }

  const app = `folio.${vaultId}.`
  // The chat had one place for all notes. Now each note has its own.
  const {
    wide,
    side: _side,
    chatBeside: _beside,
    ...prefs
  } = object(takenJSON(app + 'preferences')) as Record<string, unknown>
  // At first, a page was only narrow or wide.
  if (wide) prefs.contentWidth ??= 'wide'
  for (const [field, value] of Object.entries(prefs)) keep(`prefs.${field}`, value ?? undefined)
  keep('last', taken(app + 'last'))
  each(app + 'scroll.', (id, key) => keep(`scroll:${id}`, takenJSON(key)))

  const sidebar = `folio:${vaultId}:${ownerId}:${deviceId}:`
  keep('sort', taken(sidebar + 'sort'))
  keep('sidebar', taken(sidebar + 'view'))
  keep('chats', taken(sidebar + 'chats-kind'))
  if (taken(sidebar + 'recent')) keep('recent', true)
  for (const id of list(takenJSON(sidebar + 'expanded'))) keep(`folder:${String(id)}`, true)
  for (const [id, time] of Object.entries(object(takenJSON(sidebar + 'opened')))) keep(`opened:${id}`, time)

  // The places in PDFs, and which of the same words in them somebody meant.
  each('folio.paper.', (rest, key) => {
    const [id, chosen] = rest.split('.')
    keep(chosen ? `chosen:${id}` : `paper:${id}`, takenJSON(key))
  })
  each('folio.view-groups.', (id, key) => keep(`groups:${id}`, takenJSON(key)))
  each('folio.tools.', (row, key) => keep(`tools.${row}`, takenJSON(key)))
  keep('colors', takenJSON('folio.pictureColors'))
  if (taken('folio.properties.open') === '1') keep('properties', true)
}
