import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { BlockElement } from '../render/blockElement'
import { carry, gapAt, markPlace, placer } from './carry'
import { galleryAt, isPicture, leaves } from '../media/gallery'
import { moveSizes } from '../render/layout'
import { moveRows } from './moveBlocks'
import { applyMove } from './selectionDrag'
import type { Span } from '../text/textChanges'

const listItem = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/
// All there is before the text of a quote or list item.
const marker = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?$/
// Blocks whose lines must stay together: media never lands inside them.
const solid =
  /^(FencedCode|CodeBlock|FrameBlock|Frontmatter|Table|HTMLBlock|CommentBlock|DisplayMath|FolioBlock)$/

// Keep a drop after line `after` outside code, tables, front matter and other
// multi-line blocks: before the block when it starts there, otherwise after it.
function outside(state: EditorState, after: number) {
  if (after < 1 || after >= state.doc.lines) return after
  const end = state.doc.line(after).to
  for (let node = syntaxTree(state).resolveInner(end, -1); node.parent; node = node.parent)
    if (solid.test(node.name) && node.from < end && node.to > end) {
      const first = state.doc.lineAt(node.from).number
      // Front matter stays the first thing in the note.
      if (node.name === 'Frontmatter') return state.doc.lineAt(node.to).number
      return first - 1 === 0 || after - first < state.doc.lineAt(node.to).number - after
        ? first - 1
        : state.doc.lineAt(node.to).number
    }
  return after
}

const blank = (state: EditorState, line: number) =>
  line >= 1 && line <= state.doc.lines && !state.doc.line(line).text.trim()

// The gallery that a picture is part of. Nothing for a gallery as a whole.
export function galleryAround(state: EditorState, { from, to }: Span) {
  const pictures = galleryAt(syntaxTree(state), state.doc, from)
  return pictures && to - from < pictures.at(-1)!.to - pictures[0].from ? pictures : null
}

// The block at `span` and what to remove with it: its lines, or its place in a
// gallery.
function take(state: EditorState, span: Span) {
  const { from, to } = span
  const { doc } = state,
    line = doc.lineAt(from),
    end = doc.lineAt(to),
    media = doc.sliceString(from, to)
  const pictures = galleryAround(state, span)
  if (pictures) {
    const index = pictures.findIndex((one) => one.from === from)
    return { media, line: 0, remove: leaves(pictures, Math.max(0, index)) }
  }
  // Take one blank neighbour along so the old place doesn't keep two.
  const collapse =
    (line.number === 1 || blank(state, line.number - 1)) &&
    blank(state, end.number + 1) &&
    end.number + 1 < doc.lines
  const remove =
    end.number < doc.lines
      ? { from: line.from, to: (collapse ? doc.line(end.number + 1).to : end.to) + 1 }
      : { from: Math.max(0, line.from - 1), to: end.to }
  return { media, line: line.number, remove }
}

// Tags that only hold a picture. Without it, nothing of them would be left.
const wrappers = /<\/?(?:a|center|div|figure|p|picture|source|span)\b[^>]*>/gi

// Remove a picture or another block, and what only belonged to it: its lines, its
// place in a gallery, or the space beside it in text. `block` is the table or the
// HTML that a picture is part of.
export function removeBlock(state: EditorState, part: Span, block?: Span): TransactionSpec {
  const { doc } = state
  const text = (from: number, to: number) => doc.sliceString(from, to)
  let { from, to } = part
  let within = block
  if (block && !(text(block.from, from) + text(to, block.to)).replace(wrappers, '').trim()) {
    ;({ from, to } = block)
    within = undefined
  }
  // A link around nothing but the picture.
  for (let node = syntaxTree(state).resolveInner(from, 1); node.parent; node = node.parent)
    if (node.name === 'Link' && text(node.from + 1, node.to).startsWith(text(from, to) + ']'))
      ({ from, to } = node)
  const before = text(doc.lineAt(from).from, from),
    after = text(to, doc.lineAt(to).to)
  const pictures = galleryAround(state, { from, to })
  let remove = { from, to }
  if (pictures) {
    remove = take(state, remove).remove
    within = { from: pictures[0].from, to: pictures.at(-1)!.to }
  } else if (/^[ \t]*(?:>[ \t]?)*$/.test(before) && !after.trim()) remove = take(state, remove).remove
  else if (/(?:^|[ \t])$/.test(before) && /^[ \t]/.test(after)) remove.to++
  else if (/[ \t]$/.test(before) && !after && !marker.test(before)) remove.from--
  return {
    changes: remove,
    // Nothing can be typed inside a hidden block.
    selection: { anchor: within ? within.to - (remove.to - remove.from) : remove.from },
    annotations: isolateHistory.of('full'),
    userEvent: 'delete.block',
  }
}

function drop(state: EditorState, { media, remove }: ReturnType<typeof take>, at: number, insert: string) {
  if (at > remove.from && at < remove.to) return null
  const changes = state.changes([remove, { from: at, insert }])
  const start = changes.mapPos(at, 1) - insert.length + insert.indexOf(media)
  return {
    changes,
    selection: EditorSelection.range(start, start + media.length),
    annotations: isolateHistory.of('full'),
    userEvent: 'move.drop',
    scrollIntoView: true,
  }
}

/** An edit that moves a picture or a row. It is selected at its new place. */
type Move = ReturnType<typeof drop>

/** What to write right behind line `after`, which isn't the first, to put media below it. */
export function below(state: EditorState, after: number, media: string, next = after + 1) {
  const { doc } = state
  const spaced = next <= doc.lines && !blank(state, next) ? '\n' : ''
  const previous = doc.line(after)
  const item = listItem.exec(previous.text)
  let inList = false,
    header = false
  for (let node = syntaxTree(state).resolveInner(previous.to, -1); node.parent; node = node.parent) {
    if (node.name === 'ListItem') inList = true
    if (node.name === 'Frontmatter') header = true
  }
  if (item) return '\n' + ' '.repeat(item[0].length) + media
  if (inList && previous.text.trim()) return '\n' + /^[ \t]*/.exec(previous.text)![0] + media
  return (!previous.text.trim() || header ? '\n' : '\n\n') + media + spaced
}

// Move media to just after line `after` (0 puts it first). It joins a list item
// it lands in and stands as its own paragraph elsewhere.
export function moveMedia(state: EditorState, source: Span, after: number): Move {
  const { doc } = state
  const taken = take(state, source),
    { media, line } = taken
  after = outside(state, after)
  if (line && (after === line || after === line - 1)) return null
  const next = after + 1 === line ? line + 1 : after + 1
  if (after === 0) {
    const spaced = next <= doc.lines && !blank(state, next) ? '\n' : ''
    return drop(state, taken, 0, media + '\n' + spaced)
  }
  return drop(state, taken, doc.line(after).to, below(state, after, media, next))
}

// Move a picture right before or after another one, on the same line.
export function joinPicture(state: EditorState, source: Span, target: Span, before: boolean): Move {
  const [left, right] = before ? [source, target] : [target, source]
  // It is already there.
  if (
    source.from === target.from ||
    (left.to <= right.from && !/[^ \t]/.test(state.sliceDoc(left.to, right.from)))
  )
    return null
  const taken = take(state, source)
  return before
    ? drop(state, taken, target.from, taken.media + ' ')
    : drop(state, taken, target.to, ' ' + taken.media)
}

// The picture under a point, as far as it is in view.
function pictureAt(view: EditorView, x: number, y: number) {
  for (const host of view.contentDOM.querySelectorAll<HTMLElement>(':scope > .folio-rendered')) {
    const bounds = host.getBoundingClientRect()
    if (y < bounds.top || y >= bounds.bottom) continue
    const strip = host.querySelector<HTMLElement>('.fr-gallery .fr-strip')
    if (!strip && !host.querySelector(':scope > .fr-embed > .fr-frame:not(.fr-sized)')) return null
    for (const picture of host.querySelectorAll('.fr-picture')) {
      const box = picture.getBoundingClientRect()
      if (x < box.left - 4 || x >= box.right + 4 || y < box.top || y >= box.bottom) continue
      const line = view.state.doc.lineAt(view.posAtDOM(host))
      const start = line.from + /^[ \t]*/.exec(line.text)![0].length
      const slot = picture.closest<HTMLElement>('[data-image-offset]')
      const from = start + Number(slot?.dataset.imageOffset ?? 0)
      const to = slot ? from + Number(slot.dataset.imageLength) : start + line.text.trim().length
      return { from, to, box, strip, element: slot ?? host }
    }
  }
  return null
}

// Where a picture lands beside another one that is under the pointer. Nothing over its own
// place in a gallery, and undefined where it goes between lines.
function besidePicture(view: EditorView, x: number, y: number, moving: HTMLElement) {
  const over = pictureAt(view, x, y)
  if (!over) return
  const { box, strip, element } = over
  const across = (x - box.left) / box.width,
    down = (y - box.top) / box.height
  // A gallery takes pictures anywhere but at its top and bottom, a single one at its sides.
  if (strip ? down <= 0.15 || down >= 0.85 : element === moving || (across >= 0.25 && across <= 0.75)) return
  return element === moving ? null : { ...over, before: across < 0.5 }
}

// Drag a picture by pointer to another place between lines, or beside another
// picture when it `joins` them. A plain click still selects the picture; a drag
// of a few pixels starts the move.
function dragMedia(
  view: EditorView,
  host: HTMLElement,
  down: PointerEvent,
  source: () => Span | null,
  joins: boolean,
) {
  let drop: ((from: Span) => void) | null = null
  // The lines of a picture that isn't in a gallery.
  const rows = () => {
    const from = source()
    if (!from || galleryAround(view.state, from)) return null
    const { doc } = view.state
    return { first: doc.lineAt(from.from).number, last: doc.lineAt(from.to).number }
  }
  const places = placer(view, rows)
  const write = (from: Span, spec: Move) => {
    if (!spec) return
    const by = spec.selection.from - from.from
    view.dispatch({ ...spec, effects: moveSizes(view, from, (pos) => pos + by) })
  }
  carry(view, down, {
    start: () => host.classList.add('fr-moving'),
    over(x, y) {
      drop = null
      const beside = joins ? besidePicture(view, x, y, host) : undefined
      if (beside === null) return null
      if (beside) {
        const { box, strip, before } = beside
        drop = (from) => write(from, joinPicture(view.state, from, beside, before))
        const shown = strip?.getBoundingClientRect()
        if (shown && x < shown.left + 40) strip!.scrollLeft -= 14
        else if (shown && x > shown.right - 40) strip!.scrollLeft += 14
        const edge = before ? box.left - 4 : box.right + 4
        const left = Math.min(Math.max(edge, shown?.left ?? -Infinity), shown?.right ?? Infinity) - 1.5
        return { left, top: box.top, width: 3, height: box.height }
      }
      const own = rows()
      if (!own) {
        const { after } = gapAt(view, y)
        drop = (from) => write(from, moveMedia(view.state, from, after))
        return markPlace(view, { after, prefix: '' })
      }
      const place = places.at(y)
      if (!place) return null
      drop = ({ from, to }) =>
        applyMove(view, own, moveRows(view.state, own, place, 'move.drop', { anchor: from, head: to }))
      return markPlace(view, place)
    },
    end(dropped) {
      places.stop()
      host.classList.remove('fr-moving')
      const from = source()
      if (dropped && from) drop?.(from)
      view.focus()
    },
  })
}

/** Lets the picture of a block, or each picture of a gallery, be dragged elsewhere. */
export function dragPictures({ host, view, source, target: file, pictures, span }: BlockElement) {
  host.addEventListener('pointerdown', (event) => {
    const target = event.target as Element
    if (event.button !== 0 || event.pointerType === 'touch' || !target.closest('.fr-picture')) return
    const slot = target.closest<HTMLElement>('[data-image-offset]')
    const picture = pictures.find(({ from }) => String(from) === slot?.dataset.imageOffset)
    const place = () => {
      const { from, to } = span()
      if (view.state.doc.lineAt(from).text.trim() !== source.trim()) return null
      return picture ? { from: from + picture.from, to: from + picture.to } : { from, to }
    }
    if (target.closest('button') || !place()) return
    dragMedia(view, slot ?? host, event, place, !!picture || isPicture(file ?? ''))
  })
}
