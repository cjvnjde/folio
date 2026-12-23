import type { VaultAction } from '../api'
import type { AssistantProps } from './types'
import { validatePath, validateText } from '../vault/validation'
import { abortable } from './abortable'
import { validate } from './changes'

// Resolve and stage every target before modifying the first buffer. Paths are
// advisory for edits. Identity, revision and the actual quote all have to match.
export async function prepareWorkspace(
  props: () => AssistantProps,
  actions: VaultAction[],
  signal: AbortSignal,
) {
  const { vault, recent } = props()
  await abortable(vault.sync(), signal)
  const steps: (() => Promise<void>)[] = []
  for (const action of actions) {
    signal.throwIfAborted()
    const entries = props().vault.entries
    if ('entry' in action) {
      const e = entries.find((e) => e.id === action.entry.id)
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
        validatePath(entries, action.to, action.entry.kind, action.entry.id)
        steps.push(() => vault.move(action.entry.id, action.to))
        break
      }
      case 'create_folder':
      case 'create_note': {
        const kind = action.kind === 'create_note' ? 'note' : 'folder'
        const text = action.kind === 'create_note' ? action.text : ''
        validateText(text)
        validatePath(entries, action.path, kind)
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
