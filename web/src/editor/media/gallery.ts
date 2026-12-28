import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type Text as Doc } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { linkUrl } from '../../markdown/nodes'
import { linkAddress } from '../../markdown/references'
import { linkedFile, picturePath } from '../../vault/fileTypes'
import { linkTarget } from '../../vault/links'
import { isMarkers } from '../text/lists'
import { inMessage } from '../text/presentation'
import { reel } from './reel'
import type { Span } from '../text/textChanges'

/** What the Markdown of a picture, or of another file that shows in the note, says. */
export interface Embedded {
  target: string
  wiki: boolean
  alt: string
  width: number
}
export interface Picture extends Span, Embedded {}

export const isPicture = (target: string) =>
  /^https?:\/\//i.test(target) || picturePath.test(linkedFile(target))

// The pictures of a line that holds several of them and nothing else but the mark of a
// list item or a quote. Such a line shows as a gallery that scrolls sideways.
export function galleryAt(tree: Tree, doc: Doc, pos: number): Picture[] | null {
  const { text } = doc.lineAt(pos)
  if (text.indexOf('![', text.indexOf('![') + 1) < 0) return null
  const pictures = picturesOn(tree, doc, pos)
  return pictures && pictures.length > 1 ? pictures : null
}

/** Reads an `Image` or a `WikiEmbed` of the syntax tree. */
export function readEmbedded(tree: Tree, doc: Doc, node: SyntaxNode): Embedded {
  const { name, from, to } = node
  if (name === 'WikiEmbed') {
    const written = doc.sliceString(from + 3, to - 2),
      target = linkTarget(written, true).trim()
    const [, alias = ''] = written.split('|')
    const width = Number(/^(\d{1,4})(?:x\d{1,4})?$/.exec(alias)?.[1] ?? 0)
    return { target, wiki: true, alt: width ? '' : alias, width }
  }
  const marks = node.getChildren('LinkMark')
  const plain = (a: number, b: number) => doc.sliceString(a, b).replace(/\\([!-/:-@[-`{-~])/g, '$1')
  return {
    target: linkTarget(linkAddress(tree, doc, node) ?? '', false),
    wiki: false,
    alt: marks.length > 1 ? plain(marks[0].to, marks[1].from) : '',
    width: 0,
  }
}

/** The pictures of a line that has nothing else, also a single one. */
export function picturesOn(tree: Tree, doc: Doc, pos: number): Picture[] | null {
  const line = doc.lineAt(pos)
  const pictures: Picture[] = []
  tree.iterate({
    from: line.from,
    to: line.to,
    enter({ name, from, to, node }) {
      if (name !== 'Image' && name !== 'WikiEmbed') return
      // One that names its address elsewhere stands for itself.
      const named = name === 'Image' && !linkUrl(node)
      pictures.push({ from, to, ...readEmbedded(tree, doc, node), ...(named && { target: '' }) })
      return false
    },
  })
  if (!pictures.length || !pictures.every(({ target }) => isPicture(target))) return null
  if (!isMarkers(doc.sliceString(line.from, pictures[0].from))) return null
  let end = pictures[0].from
  for (const { from, to } of [...pictures, { from: line.to, to: line.to }]) {
    if (/\S/.test(doc.sliceString(end, from))) return null
    end = to
  }
  return pictures
}

// Left and Right go through the pictures of a gallery one by one, from its near
// edge to its far one. Null when the selection isn't at a gallery.
export function stepPicture(state: EditorState, forward: boolean): EditorSelection | null {
  const { from, to, empty } = state.selection.main
  if (state.selection.ranges.length > 1 || state.facet(inMessage)) return null
  const pictures = galleryAt(syntaxTree(state), state.doc, from)
  if (!pictures) return null
  const first = pictures[0].from,
    last = pictures.at(-1)!.to
  if (empty) {
    if (forward ? from > first : to < last) return null
    const { from: anchor, to: head } = pictures.at(forward ? 0 : -1)!
    return EditorSelection.single(anchor, head)
  }
  const index = pictures.findIndex((one) => one.from === from && one.to === to)
  if (index < 0) return null
  const next = pictures[index + (forward ? 1 : -1)]
  return next ? EditorSelection.single(next.from, next.to) : EditorSelection.single(forward ? last : first)
}

// What to remove so that a picture leaves the line without a double space.
export function leaves(pictures: Span[], index: number): Span {
  const { from, to } = pictures[index]
  const next = pictures[index + 1]
  return next ? { from, to: next.from } : { from: pictures[index - 1].to, to }
}

// The same galleries in a note that is only shown, such as an embedded one.
export function showGalleries(root: HTMLElement) {
  const parents = new Set(Array.from(root.querySelectorAll('[data-picture]'), (slot) => slot.parentElement!))
  for (const parent of parents) {
    // A table cell is as wide as its column.
    if (parent.closest('td, th')) continue
    let line: Node[] = []
    const end = () => {
      const slots = line.filter((node) => !(node instanceof Text) || node.data.trim())
      if (
        slots.length > 1 &&
        slots.every((slot) => slot instanceof HTMLElement && 'picture' in slot.dataset)
      ) {
        const strip = document.createElement('span')
        strip.className = 'fr-strip'
        const place = document.createComment('')
        ;(slots[0] as HTMLElement).before(place)
        // A block of its own needs no line break after it.
        const last = line.at(-1)!.nextSibling
        if (last instanceof HTMLBRElement) last.remove()
        for (const node of line) if (!slots.includes(node)) (node as ChildNode).remove()
        strip.append(...slots)
        place.replaceWith(reel(strip))
      }
      line = []
    }
    for (const node of [...parent.childNodes]) {
      if (node instanceof HTMLBRElement) end()
      else line.push(node)
    }
    end()
  }
}
