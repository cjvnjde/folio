import type { Document, Entry, Operation, ProposedEdit, Revision, Thread, VaultAction } from '../api'
import { copyAsset } from '../sync/copyAsset'
import { locate, project } from '../sync/model'
import type { Queued } from '../sync/storage'
import type { Vault } from '../sync/types'
import { dirname } from '../vault/paths'
import { validatePath, validateText } from '../vault/validation'
import { abortable } from './abortable'
import { changeCanvas, createCanvas } from './canvas'
import { applyChange, validate } from './changes'
import type { AssistantProps } from './types'

// The entries as the vault leaves them after one more operation.
function after(entries: Entry[], op: Partial<Operation>): Entry[] {
  const staged = project({ entries, pending: [{ opId: crypto.randomUUID(), ...op } as Queued] })
  // The vault creates missing parents by itself.
  for (let parent = dirname(op.path ?? ''); parent; parent = dirname(parent))
    if (!staged.some((e) => !e.deleted && e.path === parent))
      staged.push({ id: crypto.randomUUID(), path: parent, kind: 'folder', revision: 0, size: 0, hash: '' })
  return staged
}

// Changes to a canvas name single shapes and those to a discussion single
// messages, so they also fit a newer version. A move leaves the content alone.
const tolerant = new Set<VaultAction['kind']>(['edit_canvas', 'create_canvas', 'thread', 'delete_thread'])

const sameContent = (a: Entry, b: Entry) => a.revision === b.revision && a.hash === b.hash

function check(kind: VaultAction['kind'], seen: Entry, now?: Entry, written?: boolean) {
  if (!now || (now.deleted && !seen.deleted)) throw new Error(`${seen.path} is gone.`)
  if (tolerant.has(kind)) return
  const moved = now.path !== seen.path || !now.deleted !== !seen.deleted
  if (moved || (!sameContent(now, seen) && kind !== 'move' && !written))
    throw new Error('A target changed. Try again.')
}

/** The text of a file with some changes. Fails unless every one fits the text it was made for. */
const edited = (text: string, edits: ProposedEdit[]) =>
  validate(text, edits).reduceRight(
    (result, { from, to, replacement }) => result.slice(0, from) + replacement + result.slice(to),
    text,
  )

/** Brings a discussion to where the assistant left it, with what others said meanwhile. */
async function discuss(vault: Vault, documentId: string, thread: Thread, anchored?: boolean) {
  await vault.flush()
  const { text, threads } = await vault.read(documentId)
  const live = threads.find((t) => t.id === thread.id)
  if (!live && !anchored) throw new Error('A discussion is gone.')
  const said = new Set(live?.messages.map((m) => m.id))
  const next: Thread = {
    ...(live ?? thread),
    documentId,
    updatedAt: thread.updatedAt,
    messages: [...(live?.messages ?? []), ...thread.messages.filter((m) => !said.has(m.id))],
  }
  if (anchored) {
    const { quote, visible, prefix, suffix } = thread
    const from = text.startsWith(quote, thread.from) ? thread.from : locate(thread, text)
    if (from < 0) throw new Error('The passage of a comment changed.')
    Object.assign(next, { from, to: from + quote.length, quote, visible, prefix, suffix })
  }
  // Only the text decides whether a passage is still there.
  const lost = !anchored && thread.status !== 'resolved' && live?.status === 'detached'
  if (!lost && thread.status !== 'detached') next.status = thread.status
  await vault.thread(next)
}

// Resolve and stage every target before modifying the first buffer. Identity,
// place and for most changes the content have to be those that the run saw.
// Where files go is checked against the vault as the operations before leave it.
// The open note can have more in it by now than the run saw, which is `beside`.
export async function prepareWorkspace(
  props: () => AssistantProps,
  actions: VaultAction[],
  signal: AbortSignal,
  beside?: Document,
) {
  const { vault, recent } = props()
  await abortable(vault.sync(), signal)
  const { entries } = props().vault
  let staged = entries
  const steps: (() => Promise<unknown>)[] = []
  for (const action of actions) {
    signal.throwIfAborted()
    const { path } = action
    const seen = 'entry' in action ? action.entry : undefined
    if (seen) {
      const now = entries.find((e) => e.id === seen.id)
      check(action.kind, seen, now, action.kind === 'edit' && beside?.id === seen.id)
    }
    // The file of the change, now and when its turn comes.
    const target = () => {
      const entry = staged.find((e) => (seen ? e.id === seen.id : !e.deleted && e.path === path))
      if (!entry) throw new Error(`${path} is gone.`)
      return entry
    }
    const id = () => {
      const entry = seen ?? vault.at(path)
      if (!entry) throw new Error(`${path} is gone.`)
      return entry.id
    }
    switch (action.kind) {
      case 'edit': {
        const { entry } = action
        const open = beside?.id === entry.id && sameContent(beside, entry) ? beside : undefined
        const base = open ?? (await abortable(vault.read(entry.id), signal))
        if (
          base.kind !== 'note' ||
          base.deleted ||
          base.path !== entry.path ||
          !sameContent(base, entry) ||
          ('parentOpId' in base && base.parentOpId)
        )
          throw new Error('A target changed. Sync and try again.')
        const patches = validate(base.text, action.edits)
        const change = recent.prepare(base.id, base.text, patches)
        validateText(change.text)
        steps.push(async () => {
          const now = props()
          if (now.editor.current && now.vault.doc?.id === base.id) {
            if (applyChange(now, base.id, base.text, patches)) return
            throw new Error('The open note changed too much meanwhile. Try again.')
          }
          await vault.editOther(base, change.text)
          change.remember()
        })
        break
      }
      case 'move': {
        const { id: entityId, kind } = target()
        validatePath(staged, action.to, kind, entityId)
        staged = after(staged, { kind: 'move', entityId, path: action.to })
        steps.push(() => vault.move(id(), action.to, true))
        break
      }
      case 'trash': {
        staged = after(staged, { kind: 'trash', entityId: target().id })
        steps.push(() => vault.trash(id()))
        break
      }
      case 'restore': {
        const { entry, revision } = action
        if (revision) {
          const version = { id: entry.id, kind: entry.kind, revision } as Revision
          steps.push(() => vault.restore(entry.id, version, true))
          break
        }
        validatePath(staged, path, entry.kind, entry.id)
        staged = after(staged, { kind: 'restore', entityId: entry.id, path })
        steps.push(() => vault.restore(entry.id, undefined, true))
        break
      }
      case 'edit_file': {
        const { edits } = action
        target()
        if (seen) edited(await abortable(vault.readAsset(seen.id), signal), edits)
        steps.push(() => vault.editAsset(id(), async (text) => edited(text, edits)))
        break
      }
      case 'edit_canvas': {
        steps.push(() => changeCanvas(props().vault, action.entry.id, action.canvas))
        break
      }
      case 'create_canvas':
      case 'copy': {
        validatePath(staged, path, 'asset')
        staged = after(staged, { kind: 'create', entityId: crypto.randomUUID(), fileKind: 'asset', path })
        steps.push(async () => {
          if (action.kind === 'create_canvas')
            return createCanvas(props().vault, path, action.canvas ?? [], action.entry)
          const copy = await copyAsset(vault, action.entry, path)
          if (copy.path !== path) throw new Error(`${path} already exists.`)
        })
        break
      }
      case 'create_folder':
      case 'create_note': {
        const fileKind = action.kind === 'create_note' ? 'note' : 'folder'
        const text = action.kind === 'create_note' ? action.text : ''
        validateText(text)
        validatePath(staged, path, fileKind)
        staged = after(staged, { kind: 'create', entityId: crypto.randomUUID(), fileKind, path, text })
        steps.push(() => vault.create(path, fileKind, text, true))
        break
      }
      case 'thread': {
        target()
        steps.push(() => discuss(vault, id(), action.thread, action.anchored))
        break
      }
      case 'delete_thread': {
        target()
        steps.push(async () => {
          const { threads } = await vault.read(id())
          const live = threads.find((t) => t.id === action.thread.id)
          if (live) await vault.deleteThread(live)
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
