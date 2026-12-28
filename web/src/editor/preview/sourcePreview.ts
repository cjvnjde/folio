import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { EditorProps } from '../types'
import { equationAt } from '../equations/equation'
import { liveData, tableInput } from '../charts/liveData'
import { readEmbedded, type Embedded } from '../media/gallery'
import { hoverCard } from '../parts/hoverCard'
import { blockNames } from '../text/presentation'
import { renderBlock, type Block } from '../render/render'
import { linkUrl } from '../../markdown/nodes'
import { linkAddress } from '../../markdown/references'
import { whileResting } from '../../ui/rest'
import { OtherNotes } from '../views/views'

export interface SourcePreview {
  from: number
  to: number
  kind: Block
  source: string
  // The picture path, or the table an HTML chart reads.
  target?: string
  shows?: Embedded
}

// What Live Preview would render for the Markdown at this position: a
// picture, a diagram, an HTML chart, a dynamic view or a formula.
export function previewAt(state: EditorState, pos: number, side: -1 | 1 = 1): SourcePreview | null {
  const text = (from: number, to: number) => state.sliceDoc(from, to)
  for (let node = syntaxTree(state).resolveInner(pos, side); node.parent; node = node.parent) {
    const { from, to } = node
    switch (node.name) {
      case 'Image': {
        const marks = node.getChildren('LinkMark')
        if (marks.length < 2) return null
        const label = text(marks[0].to, marks[1].from)
        const address = linkAddress(syntaxTree(state), state.doc, node)
        if (!address) return null
        const source = linkUrl(node) ? text(from, to) : `![${label}](${address})`
        const shows = readEmbedded(syntaxTree(state), state.doc, node)
        return { from, to, kind: 'embed', source, target: shows.target, shows }
      }
      case 'WikiEmbed': {
        const shows = readEmbedded(syntaxTree(state), state.doc, node)
        return { from, to, kind: 'embed', source: text(from, to), target: shows.target, shows }
      }
      case 'HTMLTag':
      case 'HTMLBlock': {
        const source = text(from, to)
        return /^<img\b[^>]*>$/i.test(source.trim()) ? { from, to, kind: 'html', source } : null
      }
      case 'DisplayMath':
      case 'InlineMath': {
        const equation = equationAt(state.doc, node)
        if (!equation) return null
        return { from, to, kind: equation.display ? 'math' : 'inlineMath', source: equation.source }
      }
      case 'FencedCode': {
        const info = node.getChild('CodeInfo')
        const description = info ? text(info.from, info.to).trim() : ''
        const top = node.parent?.name === 'Document'
        const html = top && /^html-embed(?:[ \t]+table=(previous|[1-9]\d{0,5}))?$/i.exec(description)
        const kind: Block | null = html
          ? 'interactive'
          : /^mermaid$/i.test(description.split(/\s/, 1)[0])
            ? 'mermaid'
            : (top && blockNames.get(description)) || null
        const close = node.getChildren('CodeMark')[1]
        if (!kind || !close) return null
        const head = state.doc.lineAt(from),
          tail = state.doc.lineAt(close.from)
        if (tail.number <= head.number) return null
        const source = text(head.to + 1, Math.max(head.to + 1, tail.from - 1))
        const target = html ? tableInput(syntaxTree(state), from, html[1]) : undefined
        return { from, to, kind, source, target }
      }
    }
  }
  return null
}

const MOST_HEIGHT = 420

/**
 * In Source mode, shows what Live Preview would render for the picture, diagram, chart or
 * formula that the mouse rests on.
 */
export function sourcePreview(props: () => EditorProps) {
  const others = new OtherNotes()
  return ViewPlugin.define((view) => {
    const ends = new AbortController()
    whileResting(
      view.contentDOM,
      ({ x, y }, shown) => {
        if (!props().source) return
        const pos = view.posAtCoords({ x, y })
        const line = pos !== null && view.coordsAtPos(pos)
        // The empty space beside a line isn't part of what is written there.
        if (!line || y < line.top || y > line.bottom) return
        if (Math.abs(x - line.left) > 2 * view.defaultCharacterWidth) return
        const found = previewAt(view.state, pos, x < line.left ? -1 : 1)
        if (found) showPreview(view, found, props(), others, { x, line }, shown)
      },
      ends.signal,
    )
    return { destroy: () => ends.abort() }
  })
}

function showPreview(
  view: EditorView,
  found: SourcePreview,
  props: EditorProps,
  others: OtherNotes,
  { x, line }: { x: number; line: { top: number; bottom: number } },
  shown: AbortSignal,
) {
  const beside = { left: x - 24, top: line.top, bottom: line.bottom }
  const { card, show } = hoverCard(view, 'folio-source-preview', beside, MOST_HEIGHT, shown)
  const host = document.createElement('div')
  host.className = `folio-rendered fr-hover-${found.kind}`
  card.append(host)
  const { stop } = renderBlock(host, {
    kind: found.kind,
    source: found.source,
    shows: found.shows,
    props,
    others,
    interact: () => {},
    connect: (signal) =>
      view.plugin(liveData)?.connect(signal, found.kind === 'interactive' ? found.target : undefined),
    follow: (table, changed, signal) =>
      view.plugin(liveData)?.follow(() => ({ from: found.from, table: table() }), changed, signal),
    onShown: show,
  })
  shown.addEventListener('abort', stop, { once: true })
}
