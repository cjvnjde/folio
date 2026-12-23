import type { Entry, VaultAction } from '../api'
import type { AssistantProps } from './types'
import { dirname } from '../vault/paths'
import { validatePath, validateText } from '../vault/validation'
import { abortable } from './abortable'
import { changeCanvas, createCanvas } from './canvas'
import { validate } from './changes'

// The entries as the vault leaves them after one more operation: a file or
// folder is new at the path, or it moved there with everything in it.
function place(entries: Entry[], path: string, kind: Entry['kind'], id?: string): Entry[] {
  const add = (path: string, kind: Entry['kind']) =>
    placed.push({ id: crypto.randomUUID(), path, kind, revision: 0, size: 0, hash: '' })
  const from = entries.find((e) => e.id === id)?.path
  const placed = entries.map((e) =>
    from && !e.deleted && (e.path === from || e.path.startsWith(from + '/'))
      ? { ...e, path: path + e.path.slice(from.length) }
      : e,
  )
  if (!from) add(path, kind)
  // The vault creates missing parents by itself.
  for (let parent = dirname(path); parent; parent = dirname(parent))
    if (!placed.some((e) => !e.deleted && e.path === parent)) add(parent, 'folder')
  return placed
}

// Resolve and stage every target before modifying the first buffer. Paths are
// advisory for edits. Identity, revision and the actual quote all have to match.
// Files are named by the paths they had before the plan. Where they go is
// checked against the vault as the operations before leave it.
export async function prepareWorkspace(
  props: () => AssistantProps,
  actions: VaultAction[],
  signal: AbortSignal,
) {
  const { vault, recent } = props()
  await abortable(vault.sync(), signal)
  let staged = props().vault.entries
  const steps: (() => Promise<void>)[] = []
  for (const action of actions) {
    signal.throwIfAborted()
    // Changes to a canvas name single shapes, so they also fit a newer version.
    if ('entry' in action && action.kind !== 'edit_canvas') {
      const e = props().vault.entries.find((e) => e.id === action.entry.id)
      if (
        !e ||
        e.deleted ||
        e.path !== action.path ||
        e.kind !== action.entry.kind ||
        e.revision !== action.entry.revision ||
        e.hash !== action.entry.hash
      )
        throw new Error('A target changed. Try again.')
    }
    switch (action.kind) {
      case 'edit': {
        const base = await abortable(vault.read(action.entry.id), signal)
        if (
          base.kind !== 'note' ||
          base.deleted ||
          base.path !== action.path ||
          base.revision !== action.entry.revision ||
          base.hash !== action.entry.hash ||
          ('parentOpId' in base && base.parentOpId)
        )
          throw new Error('A target changed. Sync and try again.')
        const change = recent.prepare(base.id, base.text, validate(base.text, action.edits))
        validateText(change.text)
        steps.push(async () => {
          await vault.editOther(base, change.text)
          change.remember()
        })
        break
      }
      case 'move': {
        if (action.entry.kind === 'asset') throw new Error('Expected a note or folder.')
        validatePath(staged, action.to, action.entry.kind, action.entry.id)
        staged = place(staged, action.to, action.entry.kind, action.entry.id)
        steps.push(() => vault.move(action.entry.id, action.to))
        break
      }
      case 'edit_canvas': {
        if (!props().vault.entries.some((e) => e.id === action.entry.id && !e.deleted))
          throw new Error(`${action.path} is gone.`)
        steps.push(() => changeCanvas(props().vault, action.entry.id, action.canvas))
        break
      }
      case 'create_canvas': {
        validatePath(staged, action.path, 'asset')
        staged = place(staged, action.path, 'asset')
        steps.push(() => createCanvas(props().vault, action.path, action.canvas))
        break
      }
      case 'create_folder':
      case 'create_note': {
        const kind = action.kind === 'create_note' ? 'note' : 'folder'
        const text = action.kind === 'create_note' ? action.text : ''
        validateText(text)
        validatePath(staged, action.path, kind)
        staged = place(staged, action.path, kind)
        steps.push(async () => {
          await vault.create(action.path, kind, text)
        })
        break
      }
      default:
        throw new Error('Unknown workspace change.')
    }
  }
  signal.throwIfAborted()
  return steps
}
