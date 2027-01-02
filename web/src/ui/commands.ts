import { useMemo, useSyncExternalStore } from 'react'
import { keys, onMac, pressed, type KeyPress } from './shortcuts'

interface Command {
  name: string
  /** The keys it has as long as nobody changes them. Tooltips show the first ones. */
  keys: string[]
}

const app = {
  search: { name: 'Search', keys: ['Mod-k', 'Mod-o', 'Mod-Shift-f'] },
  // Every browser keeps Mod+N for its own windows. This one is free or gives way.
  create: { name: 'New note', keys: ['Mod-Shift-o'] },
  rename: { name: 'Rename the note', keys: ['F2'] },
  find: { name: 'Find in the note', keys: ['Mod-f'] },
  findNext: { name: 'Next match', keys: ['Mod-g', 'F3'] },
  findPrevious: { name: 'Previous match', keys: ['Mod-Shift-g', 'Shift-F3'] },
  line: { name: 'Go to a line', keys: ['Mod-Alt-g'] },
  source: { name: 'Source and Live Preview', keys: ['Mod-e'] },
  sidebar: { name: 'Sidebar', keys: ['Mod-.'] },
  chat: { name: 'Chat', keys: ['Mod-j'] },
  comment: { name: 'Comment', keys: ['Mod-Alt-m'] },
  save: { name: 'Save and sync', keys: ['Mod-s'] },
}
const text = {
  bold: { name: 'Bold', keys: ['Mod-b'] },
  italic: { name: 'Italic', keys: ['Mod-i'] },
  underline: { name: 'Underline', keys: ['Mod-u'] },
  strike: { name: 'Strikethrough', keys: ['Mod-Shift-x'] },
  highlight: { name: 'Highlight', keys: ['Mod-Shift-h'] },
  code: { name: 'Inline code', keys: ['Mod-`'] },
  link: { name: 'Link', keys: ['Mod-k'] },
}
const blocks = {
  text: { name: 'Text', keys: ['Mod-Alt-0'] },
  h1: { name: 'Heading 1', keys: ['Mod-Alt-1'] },
  h2: { name: 'Heading 2', keys: ['Mod-Alt-2'] },
  h3: { name: 'Heading 3', keys: ['Mod-Alt-3'] },
  number: { name: 'Numbered list', keys: ['Mod-Shift-7'] },
  bullet: { name: 'Bulleted list', keys: ['Mod-Shift-8'] },
  task: { name: 'Checklist', keys: ['Mod-Shift-9'] },
  quote: { name: 'Quote', keys: ['Mod-Shift-.'] },
  alignLeft: { name: 'Align left', keys: [] },
  alignCenter: { name: 'Align center', keys: [] },
  alignRight: { name: 'Align right', keys: [] },
  up: { name: 'Move up', keys: ['Alt-ArrowUp'] },
  down: { name: 'Move down', keys: ['Alt-ArrowDown'] },
  fold: { name: 'Collapse the section', keys: [onMac ? 'Mod-Alt-[' : 'Mod-Shift-['] },
  unfold: { name: 'Expand the section', keys: [onMac ? 'Mod-Alt-]' : 'Mod-Shift-]'] },
}

export type CommandId = keyof typeof app | keyof typeof text | keyof typeof blocks

/**
 * Every command whose keys the owner can change. Nothing else in the code names these keys:
 * handlers ask `commandsFor`, and tooltips and menus `useKeys`.
 */
export const commands: Record<CommandId, Command> = { ...app, ...text, ...blocks }
const ids = Object.keys(commands) as CommandId[]

/** The commands as the settings list them. */
export const groups = [
  { name: 'App', ids: Object.keys(app) as CommandId[] },
  { name: 'Text', ids: Object.keys(text) as CommandId[] },
  { name: 'Blocks', ids: Object.keys(blocks) as CommandId[] },
]

/** The keys that the owner chose, only for the commands that have others now. */
export type Shortcuts = Partial<Record<CommandId, string[]>>

// A link needs selected text. Without it, the same keys search.
const share = (a: CommandId, b: CommandId) => a === b || [a, b].toSorted().join() === 'link,search'

/** The keys of a command now. A default gives way to what the owner chose for another command. */
export function keysOf(id: CommandId, shortcuts: Shortcuts): string[] {
  const chosen = shortcuts[id]
  if (chosen) return chosen
  const taken = ids.flatMap((other) => (share(id, other) ? [] : (shortcuts[other] ?? [])))
  return commands[id].keys.filter((combo) => !taken.includes(combo))
}

/** The other commands that have one of these keys. */
export const holders = (id: CommandId, combos: string[], shortcuts: Shortcuts) =>
  ids.filter((other) => !share(id, other) && keysOf(other, shortcuts).some((combo) => combos.includes(combo)))

const same = (a: string[], b: string[]) => a.join(' ') === b.join(' ')
export const isChanged = (id: CommandId, shortcuts: Shortcuts) =>
  !same(keysOf(id, shortcuts), commands[id].keys)

/** Gives a command these keys, and takes them, and the ones that stand in their way, from all others. */
export function assign(id: CommandId, combos: string[], shortcuts: Shortcuts, inTheWay: string[] = []) {
  const { [id]: _, ...others } = shortcuts
  const next: Shortcuts = same(combos, commands[id].keys) ? others : { ...others, [id]: combos }
  const wanted = [...combos, ...inTheWay]
  for (const other of holders(id, wanted, next))
    next[other] = keysOf(other, next).filter((combo) => !wanted.includes(combo))
  return next
}

/** Reads stored keys. Anything damaged is left out. */
export function parseShortcuts(stored: unknown): Shortcuts {
  const given = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  const shortcuts: Shortcuts = {}
  for (const id of ids) {
    const combos = given[id]
    if (Array.isArray(combos) && combos.every((combo) => typeof combo === 'string' && combo))
      shortcuts[id] = combos
  }
  return shortcuts
}

let current: Shortcuts = {}
let byKeys = new Map<string, CommandId[]>()
const watchers = new Set<() => void>()

/** Makes the keys count for all of the app. */
export function setShortcuts(shortcuts: Shortcuts) {
  current = shortcuts
  byKeys = new Map()
  for (const id of ids)
    for (const combo of keysOf(id, shortcuts)) byKeys.set(combo, [...(byKeys.get(combo) ?? []), id])
  for (const watcher of watchers) watcher()
}
setShortcuts({})

/** What the pressed keys ask for. The first command that can be done now is the one. */
export const commandsFor = (event: KeyPress, mac = onMac) =>
  pressed(event, mac).flatMap((combo) => byKeys.get(combo) ?? [])

/** The name of the pressed keys that a command has, such as "Mod-Shift-7". */
export const comboFor = (event: KeyPress, mac = onMac) =>
  pressed(event, mac).find((combo) => byKeys.has(combo))

function watch(watcher: () => void) {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}

/** How to show the keys of a command. A component that uses this follows a change of them. */
export function useKeys() {
  const shortcuts = useSyncExternalStore(watch, () => current)
  return useMemo(() => {
    const shown = (id: CommandId) => {
      const [first] = keysOf(id, shortcuts)
      return first ? keys(first) : ''
    }
    return {
      /** Like "⌘K", or nothing for a command without keys. */
      shown,
      /** A tooltip like "Search (⌘K)". */
      titled: (label: string, id: CommandId) => (shown(id) ? `${label} (${shown(id)})` : label),
    }
  }, [shortcuts])
}
