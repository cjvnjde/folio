import { syntaxTree } from '@codemirror/language'
import type { Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ReactNode } from 'react'
import type { SourceRange } from '../../markdown/passages'
import { audioPath, canvasPath, linkedFile, sheetPath } from '../../vault/fileTypes'
import { settle, type BlockElement } from './blockElement'
import { passage } from '../text/buffer'
import { isPicture } from '../media/gallery'
import { sizesFor } from './layout'
import { asLink } from '../marks/linkOrPreview'
import { tableStart } from '../charts/liveData'
import { galleryAround, removeBlock } from '../selection/mediaMoves'
import { subjects, type Block } from './render'
import { resizes } from './resizable'
import type { Span } from '../text/textChanges'

export interface BlockMenu {
  kind: Block
  range: SourceRange
  comment: () => void
  // Set for a file or a note that shows what is in it.
  asLink?: () => void
  /** Set for a picture that can go to the chat, or a part of it. */
  chat?: () => void
  frame?: () => void
  // Set when the picture under the pointer can be edited.
  draw?: () => void
  // Opens the toolbar of a dynamic view, or a diagram for editing.
  openTools?: () => void
  // Opens the Markdown, or an equation.
  edit: () => void
  block: SourceRange
  // Set when the block can be as wide as the page and is not yet.
  widens: boolean
  // Set when the block has another size than its own.
  resized: boolean
  // The picture under the pointer, unless it is a video.
  image?: HTMLImageElement
  // Deletes the picture under the pointer, or else the block.
  remove: () => void
  // What that is called.
  subject: string
}
// CodeMirror can reuse DOM for an equivalent widget description.
export const blockMenus = new WeakMap<HTMLElement, (target: Element) => BlockMenu>()
/** What the menu has for a place in an open diagram, and what takes the focus after it. */
export const canvasMenus = new WeakMap<
  Element,
  (event: MouseEvent) => { items: ReactNode; focus: () => void }
>()
// What stays of a row of pictures has the height of the row until it is loaded.
// Without any height, the page would jump.
function keepHeight(view: EditorView, part: Span, removal: Transaction) {
  const pictures = galleryAround(view.state, part)
  const sizes = sizesFor.get(view)
  if (!pictures || !sizes) return
  const { from } = pictures[0]
  const { to } = pictures.at(-1)!
  const rest = removal.newDoc.sliceString(from, removal.changes.mapPos(to))
  if (!sizes.measure(rest)) sizes.measure(rest, sizes.measure(view.state.sliceDoc(from, to)))
}
/** Deletes a block or a picture, see `removeBlock`. */
export function deleteBlock(view: EditorView, part: Span, block?: Span) {
  // The caret can be far away, and undo goes back to where it was.
  view.dispatch({ selection: { anchor: part.from } })
  const removal = view.state.update(removeBlock(view.state, part, block))
  keepHeight(view, part, removal)
  view.dispatch(removal)
  settle(view)
}

/** Writes a link in place of what a file shows. */
export function showLink(view: EditorView, part: Span) {
  const edit = asLink(view.state, part)
  if (!edit) return
  // Undo goes back to where the caret was, as above.
  view.dispatch({ selection: { anchor: part.from } })
  view.dispatch(edit)
  settle(view)
}

// The Markdown of the picture under the pointer.
function pictureAt({ host, view, kind, target: file, span }: BlockElement, target: Element) {
  const { from: start, to: end } = span()
  if (kind === 'embed') return isPicture(file ?? '') ? { from: start, to: end } : undefined
  const { imageOffset, imageLength } = target.closest<HTMLElement>('[data-image-offset]')?.dataset ?? {}
  if (imageOffset) return { from: start + +imageOffset, to: start + +imageOffset + +imageLength! }
  if (kind !== 'table') return
  // The cells show their embeds in the order they are written.
  const slot = target.closest('[data-picture]')
  const slots = [...host.querySelectorAll('.fr-embed')].filter(
    (one) => !one.parentElement!.closest('.fr-embed'),
  )
  const spans: Span[] = []
  syntaxTree(view.state).iterate({
    from: start,
    to: end,
    enter({ name, from, to }) {
      if (name !== 'Image' && name !== 'WikiEmbed') return
      spans.push({ from, to })
      return false
    },
  })
  return slot && spans.length === slots.length ? spans[slots.indexOf(slot)] : undefined
}

// An embed can go while its file or note stays in the vault.
function subjectOf({ kind, target = '' }: BlockElement) {
  if (kind !== 'embed') return subjects[kind]
  const file = linkedFile(target)
  if (canvasPath.test(file)) return 'canvas'
  if (sheetPath.test(file)) return 'sheet'
  return audioPath.test(file) ? 'audio' : 'embed'
}

/** Tells the editor what its menu can do with a block and with a picture in it. */
export function offerMenu(
  element: BlockElement,
  {
    edit,
    openTools,
    comment,
    draw,
  }: Pick<BlockMenu, 'edit' | 'openTools'> & {
    comment: (range: SourceRange, create: boolean) => void
    /** Opens the picture at this place for editing. */
    draw: (picture: Span) => void
  },
) {
  const { host, view, kind, span } = element
  blockMenus.set(host, (target) => {
    const { from, to } = span()
    const image = target.closest<HTMLElement>('[data-image-offset]')
    const anchor = from + Number(image?.dataset.imageOffset ?? 0)
    const range = passage(view.state, anchor, anchor + Number(image?.dataset.imageLength ?? to - from))
    const picture = pictureAt(element, target)
    const slot = target.closest('.fr-picture') ?? image ?? host
    const press = (tool: string) => {
      const button = picture && (image ?? host).querySelector<HTMLElement>(tool)
      return button ? () => button.click() : undefined
    }
    const video = !!slot.querySelector('video, [data-player]')
    const size = sizesFor.get(view)?.get(from, kind, to)
    const sizeable = kind === 'table' || resizes(host)
    return {
      kind,
      range,
      comment: () => comment(range, true),
      asLink: kind === 'embed' ? () => showLink(view, span()) : undefined,
      draw: picture && (image ?? host).querySelector('.fr-draw') ? () => draw(picture) : undefined,
      chat: press('.fr-chat'),
      frame: press('.fr-frame-part'),
      openTools,
      edit: () => edit(),
      block: passage(view.state, from, to),
      widens: sizeable && !size?.fullWidth && kind !== 'gallery',
      resized: sizeable && !!size,
      image: (picture && !video && slot.querySelector<HTMLImageElement>('.fr-picture > img')) || undefined,
      subject: picture ? (video ? 'video' : 'image') : subjectOf(element),
      remove: () => {
        const { doc } = view.state
        const inside = picture && (kind === 'html' || kind === 'table')
        const start = kind === 'table' ? tableStart(doc, syntaxTree(view.state), from) : from
        deleteBlock(view, picture ?? { from: start, to }, inside ? { from, to } : undefined)
      },
    }
  })
}
