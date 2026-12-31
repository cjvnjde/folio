import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { EditorView, layer, type LayerMarker } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { longCodeAt, toggle, type Shown } from '../folding/folds'
import { blockTools, copyButton } from '../parts/blockTools'
import { icon } from '../parts/icons'
import { passage } from '../text/buffer'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import { touchesSelection } from './previewRanges'

/** The code of a block, without the indentation or the marks of a list or quote around it. */
function codeIn(state: EditorState, block: Span) {
  let node = syntaxTree(state).resolve(block.from, 1)
  while (node.parent && node.name !== 'FencedCode') node = node.parent
  return node
    .getChildren('CodeText')
    .map(({ from, to }) => passage(state, from, to).quote)
    .join('')
}

const blocks = new WeakMap<HTMLElement, Span>()

// The bar at the end of long code, wrapped in a sticky container so the backdrop
// below it is never clipped by the button element's overflow rules.
function sizeBar(view: EditorView, block: () => Span) {
  const foot = document.createElement('div')
  foot.className = 'folio-code-foot'
  const bar = document.createElement('button')
  bar.type = 'button'
  bar.className = 'folio-code-size'
  bar.onmousedown = (event) => event.preventDefault()
  bar.onclick = () => {
    const long = longCodeAt(view.state, view.state.doc.lineAt(block().from).from)
    if (long) toggle(view, long)
  }
  foot.append(bar)
  return foot
}

// As high as its block, so that the toolbar in it sticks to the top of the page
// for as long as some of the code is there, and the bar of open code to the bottom.
class CodeFrame implements LayerMarker {
  constructor(
    private readonly view: EditorView,
    private readonly props: () => EditorProps,
    readonly block: Span,
    readonly used: boolean,
    // Only for long code, and whether the caret is in the lines that fade out.
    readonly long: Shown | undefined,
    readonly clear: boolean,
    readonly box: { left: number; top: number; width: number; height: number },
  ) {}

  eq({ block, used, long, clear, box }: CodeFrame) {
    return (
      block.from === this.block.from &&
      block.to === this.block.to &&
      used === this.used &&
      long?.open === this.long?.open &&
      long?.section.code === this.long?.section.code &&
      clear === this.clear &&
      box.left === this.box.left &&
      box.top === this.box.top &&
      box.width === this.box.width &&
      box.height === this.box.height
    )
  }

  draw() {
    const { view, props } = this
    const frame = document.createElement('div')
    const block = () => blocks.get(frame)!
    const comment = () => props().onMediaComment(passage(view.state, block().from, block().to), false)
    const copy = copyButton(
      'code',
      () => codeIn(view.state, block()),
      (message) => props().onError(message),
    )
    frame.append(blockTools('code', { comment, primary: [copy] }), sizeBar(view, block))
    this.place(frame)
    return frame
  }

  update(frame: HTMLElement) {
    this.place(frame)
    return true
  }

  private place(frame: HTMLElement) {
    const { long } = this
    blocks.set(frame, this.block)
    frame.className = 'folio-code-frame'
    frame.classList.toggle('is-used', this.used)
    frame.classList.toggle('is-open', !!long?.open)
    frame.classList.toggle('is-short', long?.open === false)
    frame.classList.toggle('is-clear', this.clear)
    const foot = frame.querySelector<HTMLElement>('.folio-code-foot')!
    const bar = foot.querySelector<HTMLElement>('.folio-code-size')!
    const label = long?.open ? 'Show less' : `Show all ${long?.section.code} lines`
    foot.hidden = !long
    bar.hidden = !long
    if (long && bar.textContent !== label) bar.replaceChildren(icon(long.open ? 'fold' : 'unfold'), label)
    bar.setAttribute('aria-expanded', String(!!long?.open))
    for (const [name, value] of Object.entries(this.box)) frame.style.setProperty(name, `${value}px`)
  }
}

const FADED = 4

// The bar of open code lies over the last lines on the screen. The caret stays above it.
const clearOfBar = EditorView.scrollMargins.of(({ scrollDOM }) => {
  const bar = scrollDOM.querySelector<HTMLElement>('.is-used > .folio-code-foot:not([hidden])')
  return bar && { bottom: parseFloat(getComputedStyle(bar).bottom) + bar.offsetHeight + 6 }
})

/**
 * The toolbar of each block of code, and the bar that opens long code. CodeMirror takes the
 * first line of long code off the page once it is far enough out of sight, and a toolbar in it
 * would go as well. So both lie over the text, in a frame around the block, and only CSS keeps
 * them in view.
 */
export const codeTools = (props: () => EditorProps) => [
  clearOfBar,
  layer({
    above: true,
    class: 'folio-code-layer',
    // It is there for everyone, unlike what CodeMirror draws in a layer.
    mount: (dom) => dom.removeAttribute('aria-hidden'),
    update: (update) =>
      update.docChanged ||
      update.viewportChanged ||
      update.geometryChanged ||
      update.selectionSet ||
      syntaxTree(update.startState) !== syntaxTree(update.state),
    markers(view) {
      const { state, scrollDOM, viewport } = view
      if (props().source) return []
      const scroller = scrollDOM.getBoundingClientRect()
      const x = scrollDOM.scrollLeft - scroller.left,
        y = scrollDOM.scrollTop - scroller.top
      const frames: CodeFrame[] = []
      const add = ({ from, to }: SyntaxNodeRef) => {
        // Code that is drawn as something else, or is in a closed section, has no such line.
        const shown = view.domAtPos(state.doc.lineAt(Math.max(from, viewport.from)).from, 1).node
        const line = (shown instanceof Element ? shown : shown.parentElement)?.closest('.folio-code-line')
        if (!line) return
        const { left, right } = line.getBoundingClientRect()
        // The line beside a quote stays free.
        const start = left + line.clientLeft
        const { top } = view.lineBlockAt(from),
          { bottom } = view.lineBlockAt(to)
        const box = {
          left: start + x,
          top: view.documentTop + top + y,
          width: right - start,
          height: bottom - top,
        }
        const long = longCodeAt(state, state.doc.lineAt(from).from)
        const used = touchesSelection(state, from, to)
        const end = long && !long.open ? state.doc.lineAt(long.section.head) : null
        const clear = !!end && touchesSelection(state, state.doc.line(end.number - FADED + 1).from, end.to)
        frames.push(new CodeFrame(view, props, { from, to }, used, long, clear, box))
      }
      syntaxTree(state).iterate({
        ...viewport,
        enter(node) {
          if (node.name === 'FencedCode') add(node)
        },
      })
      return frames
    },
  }),
]
