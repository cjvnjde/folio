import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'

const listItem = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/
// Blocks whose lines must stay together: media never lands inside them.
const solid = /^(FencedCode|CodeBlock|FrameBlock|Frontmatter|Table|HTMLBlock|CommentBlock|DisplayMath|FolioBlock)$/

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

// Move the media on line `source` to just after line `after` (0 puts it first).
// It joins a list item it lands in and stands as its own paragraph elsewhere.
export function moveMedia(state: EditorState, source: number, after: number): TransactionSpec | null {
  const { doc } = state
  after = outside(state, after)
  if (after === source || after === source - 1 || source < 1 || source > doc.lines) return null
  const line = doc.line(source)
  const media = line.text.trim()
  // Take one blank neighbour along so the old place doesn't keep two.
  const collapse = blank(state, source - 1) && blank(state, source + 1) && source + 1 < doc.lines
  const remove =
    source < doc.lines
      ? { from: line.from, to: (collapse ? doc.line(source + 1).to : line.to) + 1 }
      : { from: Math.max(0, line.from - 1), to: line.to }
  const next = after + 1 === source ? source + 1 : after + 1
  const spaced = next <= doc.lines && !blank(state, next) ? '\n' : ''
  let at: number, insert: string
  if (after === 0) {
    at = 0
    insert = media + '\n' + spaced
  } else {
    const previous = doc.line(after)
    at = previous.to
    const item = listItem.exec(previous.text)
    let inList = false,
      header = false
    for (let node = syntaxTree(state).resolveInner(previous.to, -1); node.parent; node = node.parent) {
      if (node.name === 'ListItem') inList = true
      if (node.name === 'Frontmatter') header = true
    }
    if (item) insert = '\n' + ' '.repeat(item[0].length) + media
    else if (inList && previous.text.trim()) insert = '\n' + /^[ \t]*/.exec(previous.text)![0] + media
    else if (!previous.text.trim() || header) insert = '\n' + media + spaced
    else insert = '\n\n' + media + spaced
  }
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

// The line after which a drop at this point would land, and where to draw it.
function dropTarget(view: EditorView, x: number, y: number) {
  const block = view.lineBlockAtHeight(y - view.documentTop)
  const { doc } = view.state
  const below = y > view.documentTop + block.top + block.height / 2
  const after = below ? doc.lineAt(block.to).number : doc.lineAt(block.from).number - 1
  const edge = view.documentTop + (below ? block.bottom : block.top)
  return { after, edge, x }
}

// Drag a block picture by pointer to another place between lines. A plain
// click still selects the picture; a drag of a few pixels starts the move.
export function dragMedia(view: EditorView, host: HTMLElement, down: PointerEvent, source: () => number | null) {
  const x0 = down.clientX,
    y0 = down.clientY
  let started = false,
    target: ReturnType<typeof dropTarget> | null = null
  const line = document.createElement('div')
  line.className = 'folio-drop-line'
  const controller = new AbortController()
  const { signal } = controller
  function place(event: PointerEvent) {
    const bounds = view.scrollDOM.getBoundingClientRect()
    if (event.clientY < bounds.top + 40) view.scrollDOM.scrollTop -= 14
    else if (event.clientY > bounds.bottom - 70) view.scrollDOM.scrollTop += 14
    target = dropTarget(view, event.clientX, Math.min(Math.max(event.clientY, bounds.top), bounds.bottom))
    const content = view.contentDOM.getBoundingClientRect()
    const style = getComputedStyle(view.contentDOM)
    line.style.left = content.left + parseFloat(style.paddingLeft) + 'px'
    line.style.width = content.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 'px'
    line.style.top = Math.min(Math.max(target.edge, bounds.top), bounds.bottom) - 1 + 'px'
  }
  function finish(apply: boolean) {
    controller.abort()
    line.remove()
    host.classList.remove('fr-moving')
    document.documentElement.classList.remove('folio-moving-media')
    if (!started) return
    // The click that ends a drag must not also select the picture. It comes
    // right after pointerup, if at all.
    const swallow = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }))
    const from = source()
    if (!apply || !target || from === null) return
    const spec = moveMedia(view.state, view.state.doc.lineAt(from).number, target.after)
    if (spec) view.dispatch(spec)
    view.focus()
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!started) {
        if (Math.hypot(event.clientX - x0, event.clientY - y0) < 6) return
        started = true
        host.classList.add('fr-moving')
        document.documentElement.classList.add('folio-moving-media')
        document.body.append(line)
      }
      place(event)
    },
    { signal },
  )
  window.addEventListener('pointerup', () => finish(true), { signal })
  window.addEventListener('pointercancel', () => finish(false), { signal })
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      finish(false)
    },
    { signal, capture: true },
  )
}
