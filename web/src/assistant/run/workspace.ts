import {
  fetchAssetVersion,
  getHistory,
  type Entry,
  type Operation,
  type ProposedEdit,
  type Revision,
  type Thread,
  type VaultAction,
} from '../../api'
import { editOpenFile } from '../../editor/parts/fullView'
import { patchSheet } from '../../editor/sheet/patchSheet'
import { changeIcon } from '../../icons/pageIcons'
import { decode } from '../../lib/text'
import type { Patch } from '../../markdown/passages'
import { changeBlockSizes } from '../../sync/blockSizes'
import { copyAsset } from '../../sync/copyAsset'
import { changeSections } from '../../sync/folds'
import { setGlobalSpelling, setNoteSpelling } from '../../sync/noteSpelling'
import { locate, project, type View } from '../../sync/model'
import type { Queued } from '../../sync/storage'
import type { Vault } from '../../sync/types'
import { sheetPath } from '../../vault/fileTypes'
import { basename, dirname } from '../../vault/paths'
import { validatePath, validateText } from '../../vault/validation'
import { abortable } from './abortable'
import { changeCanvas, createCanvas } from './canvas'
import { applyChange, validate } from './changes'
import type { AssistantProps } from '../state/types'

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
// messages, so they also fit a newer version. The picture of an icon is a file of its own,
// and what is collapsed goes by the titles of the sections.
const tolerant = new Set<VaultAction['kind']>([
  'edit_canvas',
  'create_canvas',
  'thread',
  'delete_thread',
  'icon',
  'fold',
  'resize',
  'spelling',
])

// They need the file in its place, but not its content: a move leaves that alone, and an
// edit follows its passages to the newest text.
const inPlace = new Set<VaultAction['kind']>(['edit', 'move'])

const targetChanged = 'A target changed. Try again.'
const sameContent = (a: Entry, b: Entry) => a.revision === b.revision && a.hash === b.hash

function check({ kind }: VaultAction, seen: Entry, older: boolean, now?: Entry) {
  if (!now || (now.deleted && !seen.deleted)) throw new Error(`${seen.path} is gone.`)
  // An older version of a canvas would take away what someone drew meanwhile.
  if (kind === 'edit_canvas' && older && now.hash !== seen.hash) throw new Error(targetChanged)
  // Nothing changes an older version that a copy is made of.
  if (tolerant.has(kind) || (kind === 'copy' && older)) return
  const moved = now.path !== seen.path || !now.deleted !== !seen.deleted
  // What changed in a sheet goes into the one that is there now.
  const fits = inPlace.has(kind) || (kind === 'edit_file' && sheetPath.test(seen.path))
  if (moved || (!fits && !sameContent(now, seen))) throw new Error(targetChanged)
}

/**
 * The text of a note that the assistant saw. The note can have another one by now. Without
 * `now` it is still in the trash.
 */
async function seenText(seen: Entry, now: View | undefined, signal: AbortSignal) {
  if (now && sameContent(now, seen) && !now.parentOpId) return now.text
  try {
    const [version] = await getHistory(seen.id, seen.revision + 1, signal)
    if (version && sameContent(version, seen)) return version.text ?? ''
  } catch {
    // Without a connection there is no history.
    signal.throwIfAborted()
  }
  throw new Error(targetChanged)
}

/** The text of a file that the assistant saw, also of one in the trash. */
const versionText = async (seen: Entry, signal: AbortSignal) =>
  decode(await (await fetchAssetVersion(seen, seen.revision, signal)).arrayBuffer()).text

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

/** Whether changes for an older text of a note still fit the one that it has now. */
export async function fitsNow(props: () => AssistantProps, id: string, base: string, patches: Patch[]) {
  const { recent, vault } = props()
  try {
    recent.prepare(id, (await vault.read(id)).text, patches, base)
    return true
  } catch {
    return false
  }
}

/**
 * Makes changes for an older text of a note in the one that it has now. In the editor while the note
 * is open, and otherwise so that they can be undone there later.
 */
export async function changeNote(props: () => AssistantProps, id: string, base: string, patches: Patch[]) {
  const now = props()
  if (now.editor.current && now.vault.doc?.id === id) {
    if (applyChange(now, id, base, patches)) return
    throw new Error('The open note changed too much meanwhile. Try again.')
  }
  let remember = () => {}
  const change = (text: string) => {
    const next = now.recent.prepare(id, text, patches, base)
    remember = next.remember
    return next.text
  }
  await now.vault.editNote(id, change, true)
  remember()
}

// Resolve and stage every target before modifying the first buffer. Identity,
// place and for most changes the content have to be those that the run saw. The text of
// a note can be a newer one, as long as the passages to change are still in it.
// Where files go is checked against the vault as the operations before leave it.
export async function prepareWorkspace(
  props: () => AssistantProps,
  actions: VaultAction[],
  signal: AbortSignal,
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
    const revision = 'revision' in action ? action.revision : undefined
    if (seen) {
      const now = entries.find((e) => e.id === seen.id)
      check(action, seen, !!revision, now)
    }
    // Nothing changes when the older version that a change starts from can't be loaded.
    const older = () =>
      seen && revision ? abortable(fetchAssetVersion(seen, revision, signal), signal) : undefined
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
        // One in the trash comes back before its turn, and has no newer text until then.
        const note = entry.deleted ? undefined : await abortable(vault.read(entry.id), signal)
        if (note && (note.kind !== 'note' || note.deleted || note.path !== entry.path))
          throw new Error('A target changed. Sync and try again.')
        const base = await seenText(entry, note, signal)
        const patches = validate(base, action.edits)
        validateText(recent.prepare(entry.id, note?.text ?? base, patches, base).text)
        steps.push(() => changeNote(props, entry.id, base, patches))
        break
      }
      case 'move': {
        const { id: entityId, kind } = target()
        validatePath(staged, action.to, kind, entityId)
        staged = after(staged, { kind: 'move', entityId, path: action.to })
        steps.push(() => vault.move(id(), action.to, true))
        break
      }
      case 'icon': {
        target()
        steps.push(() => changeIcon(vault, id(), action.picture))
        break
      }
      case 'trash': {
        staged = after(staged, { kind: 'trash', entityId: target().id })
        steps.push(() => vault.trash(id()))
        break
      }
      case 'restore': {
        const { entry } = action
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
        let change = (text: string) => edited(text, edits)
        if (seen) {
          const isSheet = sheetPath.test(path)
          const text = seen.deleted || isSheet ? versionText(seen, signal) : vault.readAsset(seen.id)
          const before = await abortable(text, signal)
          const then = edited(before, edits)
          if (isSheet) change = (text) => patchSheet(text, before, then)
        }
        steps.push(() => {
          // While it is open, the owner can undo it there.
          return editOpenFile(id())?.(change) ?? vault.editAsset(id(), async (text) => change(text))
        })
        break
      }
      case 'edit_canvas': {
        const start = await (await older())?.text()
        steps.push(() => changeCanvas(props().vault, action.entry.id, action.canvas, start))
        break
      }
      case 'create_canvas':
      case 'copy': {
        validatePath(staged, path, 'asset')
        staged = after(staged, { kind: 'create', entityId: crypto.randomUUID(), fileKind: 'asset', path })
        const content = await older()
        const start = action.kind === 'create_canvas' ? await content?.text() : undefined
        steps.push(async () => {
          if (action.kind === 'create_canvas')
            return createCanvas(props().vault, path, action.canvas ?? [], action.entry, start)
          const copy = await copyAsset(vault, action.entry, path, content)
          if (copy.path !== path) throw new Error(`${path} already exists.`)
        })
        break
      }
      case 'create_file': {
        validatePath(staged, path, 'asset')
        staged = after(staged, { kind: 'create', entityId: crypto.randomUUID(), fileKind: 'asset', path })
        steps.push(async () => {
          const made = await vault.upload(new File([action.text], basename(path)), dirname(path))
          if (made.path !== path) throw new Error(`${path} already exists.`)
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
      case 'fold': {
        target()
        steps.push(async () => changeSections(id(), action.folds))
        break
      }
      case 'resize': {
        target()
        steps.push(async () => changeBlockSizes(id(), action.sizes ?? []))
        break
      }
      case 'spelling': {
        const enabled = action.spelling ?? true
        if (action.entry || action.path) {
          target()
          steps.push(async () => setNoteSpelling(id(), enabled))
        } else {
          steps.push(async () => setGlobalSpelling(enabled))
        }
        break
      }
      default:
        throw new Error('Unknown workspace change.')
    }
  }
  signal.throwIfAborted()
  return steps
}
