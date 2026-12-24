import { syntaxTree } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import type { ReactNode } from 'react'
import type { SourceRange } from '../markdown/passages'
import { settle, type BlockElement } from './blockElement'
import { passage } from './buffer'
import { isPicture, type Span } from './gallery'
import { removePicture } from './mediaDrag'
import type { Block } from './render'

export interface BlockMenu {
  kind: Block
  range: SourceRange
  comment: () => void
  // Set when the picture under the pointer can be drawn on.
  draw?: () => void
  // Opens the toolbar of a dynamic view, or a diagram for editing.
  openTools?: () => void
  // Opens the Markdown, or an equation.
  edit: () => void
  block: SourceRange
  // Set when the block has a size to choose.
  resizes: boolean
  // The picture under the pointer, unless it is a video.
  image?: HTMLImageElement
  // Set when the pointer is on a picture.
  remove?: () => void
  // Whether that picture is a video.
  video: boolean
}
// CodeMirror can reuse DOM for an equivalent widget description.
export const blockMenus = new WeakMap<HTMLElement, (target: Element) => BlockMenu>()
/** What the menu has for a place in an open diagram, and what takes the focus after it. */
export const canvasMenus = new WeakMap<
  Element,
  (event: MouseEvent) => { items: ReactNode; focus: () => void }
>()
// The editor component owns the drawing dialog. Raw offsets, like comments.
export const drawEvent = 'folio-draw'
export function drawOn(view: EditorView, range: SourceRange) {
  view.dom.dispatchEvent(new CustomEvent<SourceRange>(drawEvent, { bubbles: true, detail: range }))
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

/** Tells the editor what its menu can do with a block and with a picture in it. */
export function offerMenu(
  element: BlockElement,
  {
    edit,
    openTools,
    comment,
  }: Pick<BlockMenu, 'edit' | 'openTools'> & { comment: (range: SourceRange, create: boolean) => void },
) {
  const { host, view, kind, span } = element
  blockMenus.set(host, (target) => {
    const { from, to } = span()
    const image = target.closest<HTMLElement>('[data-image-offset]')
    const anchor = from + Number(image?.dataset.imageOffset ?? 0)
    const range = passage(view.state, anchor, anchor + Number(image?.dataset.imageLength ?? to - from))
    const picture = pictureAt(element, target)
    const slot = target.closest('.fr-picture') ?? image ?? host
    const video = !!slot.querySelector('video, [data-player]')
    return {
      kind,
      range,
      comment: () => comment(range, true),
      draw: (image ?? host).querySelector('.fr-draw') ? () => drawOn(view, range) : undefined,
      openTools,
      edit: () => edit(),
      block: passage(view.state, from, to),
      resizes: kind !== 'gallery' && !host.querySelector('.audio-row'),
      video,
      image: (picture && !video && slot.querySelector<HTMLImageElement>('.fr-picture > img')) || undefined,
      remove:
        picture &&
        (() => {
          const inside = kind === 'html' || kind === 'table'
          view.dispatch(removePicture(view.state, picture, inside ? { from, to } : undefined))
          settle(view)
        }),
    }
  })
}
