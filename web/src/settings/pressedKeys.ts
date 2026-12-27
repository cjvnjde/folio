import { commands, holders, keysOf, type CommandId, type Shortcuts } from '../ui/commands'
import { keys, onMac, parts, pressed, typesWithAlt, type KeyPress } from '../ui/shortcuts'

// Every field of text has these, from the browser or the system.
const always: Record<string, string> = {
  'Mod-a': 'Select all',
  'Mod-c': 'Copy',
  'Mod-x': 'Cut',
  'Mod-v': 'Paste',
  'Mod-Shift-v': 'Paste as plain text',
  'Mod-z': 'Undo',
  'Mod-Shift-z': 'Redo',
  'Mod-y': 'Redo',
}
// These never come to a page, or do something else at the same time.
const kept = [
  ...['Mod-n', 'Mod-t', 'Mod-w', 'Mod-q', 'Mod-Shift-n', 'Mod-Shift-t', 'Mod-Shift-w', 'Mod-Shift-q'],
  ...(onMac
    ? ['Mod-h', 'Mod-m', 'Mod-Alt-h', 'Mod-Alt-d', 'Mod-Ctrl-f', 'Mod-Ctrl-q'].concat(
        ['3', '4', '5', '6'].map((number) => 'Mod-Shift-' + number),
      )
    : ['Alt-F4']),
]
const functionKey = /^F\d+$/
const writing =
  /^(Enter|Tab|Escape|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Left|Right|Up|Down))$/
const another = onMac ? 'Hold ⌘ or ⌃ as well.' : 'Hold Ctrl or Alt as well.'

export interface Wish {
  /** The keys, such as "Mod-Shift-z". */
  combo: string
  /** Other names of the same keys, that Folio would find first. */
  inTheWay: string[]
  /** The commands that have them now. */
  taken: CommandId[]
}

/** Reads the keys that are pressed for a command. There is nothing yet while only ⌘ is held. */
export function readKeys(
  event: KeyPress,
  id: CommandId,
  shortcuts: Shortcuts,
): Wish | { problem: string } | undefined {
  const all = pressed(event)
  // With Shift or Alt a key types another character. The one that stands on it is clearer.
  const place = (event.shiftKey || event.altKey) && all.length > 1 ? 1 : 0
  const combo = all[place]
  if (!combo) return
  const { held, key } = parts(combo)
  const named = key.length > 1
  // The modifiers themselves, and keys such as those for the volume.
  if (named && !functionKey.test(key) && !writing.test(key)) return
  if (typesWithAlt(event)) return { problem: `These keys type “${event.key}”. ${another}` }
  if (!onMac && event.metaKey) return { problem: 'The system has the keys with ⊞ for itself.' }

  const tried = all.slice(0, place + 1)
  const shown = keys(combo)
  const moves = held.includes('Alt') && /^Arrow(Up|Down)$/.test(key)
  if (writing.test(key) && !moves) return { problem: `${shown} is for writing.` }
  if (!functionKey.test(key) && held.every((name) => name === 'Shift')) return { problem: another }
  if (tried.some((combo) => kept.includes(combo)))
    return { problem: `The browser or the system has ${shown} for itself.` }
  const fixed = tried.map((combo) => always[combo]).find(Boolean)
  if (fixed) return { problem: `${shown} is always for “${fixed}”.` }
  return { combo, inTheWay: all.slice(0, place), taken: holders(id, tried, shortcuts) }
}

// What people write for the keys that have a sign.
const spoken: Record<string, string[]> = {
  Mod: onMac ? ['cmd', 'command'] : ['ctrl', 'control'],
  Ctrl: ['ctrl', 'control'],
  Alt: onMac ? ['alt', 'option'] : ['alt'],
  Shift: ['shift'],
  ArrowUp: ['up', 'arrow'],
  ArrowDown: ['down', 'arrow'],
}

/** Whether a command is what someone looks for, by its name or by keys such as "⌘K" or "ctrl+k". */
export function matches(id: CommandId, typed: string, shortcuts: Shortcuts) {
  const words = typed
    .toLowerCase()
    .split(/[\s+]+/)
    .filter(Boolean)
  const name = commands[id].name.toLowerCase()
  if (words.every((word) => name.includes(word))) return true
  return keysOf(id, shortcuts).some((combo) => {
    const { held, key } = parts(combo)
    const names = [...held, key].flatMap((part) => [part.toLowerCase(), ...(spoken[part] ?? [])])
    const signs = onMac ? keys(combo).toLowerCase() : keys(key).toLowerCase()
    return words.every((word) => signs.includes(word) || names.some((name) => name.startsWith(word)))
  })
}
