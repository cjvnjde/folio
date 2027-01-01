import type { Document, EditOutcome, Entry, ProposedEdit, RunEvent } from '../../api'
import type { LayoutEdit } from '../../editor/types'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { noteOfPart } from '../../markdown/passages'
import { changeBlockSizes } from '../../sync/blockSizes'
import type { AssistantProps } from '../state/types'
import { abortable } from './abortable'
import type { Request } from './ask'
import type { Book } from './book'
import { applyChange, edited, follow as followEdits, resizeBlocks, validate, validateSizes } from './changes'
import { drawOn, warmUp } from './images'
import { changeNote, fitsNow, prepareWorkspace } from './workspace'

/** What became of the changes an answer proposed. */
export interface Applied {
  outcome: EditOutcome
  /** The note had changed meanwhile, and the edits no longer fit it. */
  missed?: boolean
  error?: string
  /** Links to a picture before and after. */
  links?: string
}

// Whether a picture that a comment changed is still the one in the note.
function shows({ vault }: AssistantProps, doc: Document, image: Entry) {
  return (
    vault.doc?.path === doc.path &&
    vault.entries.some(
      (entry) =>
        !entry.deleted && entry.id === image.id && entry.hash === image.hash && entry.path === image.path,
    )
  )
}

// A new size for a picture that then also gets a drawing. The server doesn't know the new link.
function afterDrawing(text: string, size: ProposedEdit, drawn: ProposedEdit): ProposedEdit {
  const quote = edited(text, [drawn], size)
  return { ...size, ...followEdits(size, [drawn]), expected: quote, replacement: quote }
}

/**
 * Makes the changes of an answer, which this page has to have taken: see takeChanges.ts. Changes the
 * note of the message, which can be behind another one by now, then the other files. Those stay as
 * they are when the note cannot be changed. A size that doesn't fit keeps nothing else from being done.
 * `begin` comes before the first change. Fails only when the page is closed before all are made.
 */
export async function applyAnswer(
  book: Book,
  request: Request,
  { edits = [], actions = [] }: RunEvent,
  begin: () => Promise<void>,
): Promise<Applied> {
  const { doc, key, text, passages, thread, image, signal } = request
  const quoted = passages?.filter((part) => noteOfPart(part, key) === doc.id)
  const limits = quoted?.length ? quoted : undefined
  let sizes = edits.filter(({ layout }) => layout)
  edits = edits.filter(({ layout }) => !layout)
  let applied = false
  let links: string | undefined
  let unsized: unknown
  try {
    if (image && edits.length) {
      if (edits[0].draw) {
        const drawn = await drawOn(book.props, doc.path, image, edits[0], signal)
        edits = [drawn.edit]
        links = drawn.links
        sizes = sizes.map((size) => afterDrawing(text, size, drawn.edit))
      }
      // The copy that the server made is not here yet.
      await abortable(book.props.vault.sync(), signal)
      const there = edits.filter(({ from, to }) => !thread || (from >= thread.from && to <= thread.to))
      await warmUp(book.props, doc.path, edited(text, there, thread))
    }
    const steps = actions.length ? await prepareWorkspace(() => book.props, actions, signal) : []
    await begin()
    // Nobody else makes them, so this page also does when the owner has left the note meanwhile.
    const props = book.isMounted ? book.props : undefined
    if (!props) throw new Error('The original note is no longer open.')
    const patches = validate(text, edits, limits)
    if (edits.length && !patches.length) throw new Error('Empty edit.')
    const blocks = validateSizes(text, patches, sizes, limits)
    if (props.vault.doc?.id !== doc.id && edits.length + blocks.length) {
      const now = () => book.props
      if (patches.length) {
        if (!(await fitsNow(now, doc.id, text, patches))) return { outcome: 'skipped', missed: true }
        await changeNote(now, doc.id, text, patches)
        applied = true
      }
      if (blocks.length) {
        const kept = sizes.flatMap((one) => (one.size ? [one.size] : []))
        if (kept.length) {
          changeBlockSizes(doc.id, kept)
          applied = true
        }
      }
    } else if (patches.length) {
      const change = (blocks?: LayoutEdit[]) =>
        (!image || shows(props, doc, image)) && applyChange(props, doc.id, text, patches, thread, blocks)
      try {
        applied = change(blocks)
      } catch (error) {
        if (!blocks.length) throw error
        unsized = error
        applied = change()
      }
      if (!applied) return { outcome: 'skipped', missed: true }
    } else if (blocks.length) {
      resizeBlocks(props, blocks, thread)
      applied = true
    }
    for (const step of steps) {
      signal.throwIfAborted()
      await step()
      applied = true
    }
    if (unsized) throw unsized
    return { outcome: applied ? 'applied' : 'skipped', links }
  } catch (error) {
    if (signal.reason === left) throw left
    return {
      outcome: applied ? 'partial' : 'skipped',
      error: signal.aborted ? 'Stopped.' : errorMessage(error),
    }
  }
}
