import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { layer, type EditorView, type LayerMarker } from '@codemirror/view'
import type { SyntaxNodeRef } from '@lezer/common'
import { blockTools, copyButton } from '../parts/blockTools'
import { passage } from '../text/buffer'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import { touchesSelection } from './previewRanges'

/** The code of a block, without the indentation or the marks of a list or quote around it. */
export function codeIn(state: EditorState, block: Span) {
  let node = syntaxTree(state).resolve(block.from, 1)
  while (node.parent && node.name !== 'FencedCode') node = node.parent
  return node
    .getChildren('CodeText')
    .map(({ from, to }) => passage(state, from, to).quote)
    .join('')
}

const blocks = new WeakMap<HTMLElement, Span>()

// As high as its block, so that the toolbar in it sticks to the top of the page
// for as long as some of the code is there.
class CodeFrame implements LayerMarker {
  constructor(
    private readonly view: EditorView,
    private readonly props: () => EditorProps,
    readonly block: Span,
    readonly used: boolean,
    readonly box: { left: number; top: number; width: number; height: number },
  ) {}

  eq({ block, used, box }: CodeFrame) {
    return (
      block.from === this.block.from &&
      block.to === this.block.to &&
      used === this.used &&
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
    frame.append(blockTools('code', { comment, primary: [copy] }))
    this.place(frame)
    return frame
  }

  update(frame: HTMLElement) {
    this.place(frame)
    return true
  }

  private place(frame: HTMLElement) {
    blocks.set(frame, this.block)
    frame.className = 'folio-code-frame' + (this.used ? ' is-used' : '')
    for (const [name, value] of Object.entries(this.box)) frame.style.setProperty(name, `${value}px`)
  }
}

/**
 * The toolbar of each block of code. CodeMirror takes the first line of long code off the page
 * once it is far enough out of sight, and a toolbar in it would go as well. So it lies over the
 * text, in a frame around the block, and only CSS keeps it in view.
 */
export const codeTools = (props: () => EditorProps) =>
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
        const { left, width } = line.getBoundingClientRect()
        const { top } = view.lineBlockAt(from),
          { bottom } = view.lineBlockAt(to)
        const box = { left: left + x, top: view.documentTop + top + y, width, height: bottom - top }
        frames.push(new CodeFrame(view, props, { from, to }, touchesSelection(state, from, to), box))
      }
      syntaxTree(state).iterate({
        ...viewport,
        enter(node) {
          if (node.name === 'FencedCode') add(node)
        },
      })
      return frames
    },
  })
