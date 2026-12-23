import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { hoverTooltip, type EditorView, type TooltipView } from '@codemirror/view'
import type { EditorProps } from './types'
import { equationAt } from './equation'
import { liveData, tableInput } from './liveData'
import { renderBlock, type Block } from './render'
import { referenceTarget } from '../markdown/references'
import { OtherNotes } from './views'

export interface SourcePreview {
  from: number
  to: number
  kind: Block
  source: string
  // The picture path, or the table an HTML chart reads.
  target?: string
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
        const url = node.getChild('URL'),
          key = node.getChild('LinkLabel')
        const target = url
          ? text(url.from, url.to)
          : referenceTarget(syntaxTree(state), state.doc, (key && text(key.from + 1, key.to - 1)) || label)
        if (!target) return null
        const path = target.replace(/^<|>$/g, '').replace(/\\([\\()])/g, '$1')
        return {
          from,
          to,
          kind: 'embed',
          source: url ? text(from, to) : `![${label}](${target})`,
          target: path,
        }
      }
      case 'WikiEmbed': {
        const source = text(from, to)
        return { from, to, kind: 'embed', source, target: source.slice(3, -2).split('|', 1)[0].trim() }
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
            : description === 'folio-view' && top
              ? 'view'
              : null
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

// In Source mode, hovering a picture, diagram, chart or formula shows what
// Live Preview would render. Code blocks keep their text uncovered: the
// preview sits above the block, or below it when there is no room.
export function sourcePreview(props: () => EditorProps) {
  const others = new OtherNotes()
  return hoverTooltip(
    (view, pos, side) => {
      if (!props().source) return null
      const found = previewAt(view.state, pos, side)
      if (!found) return null
      const { from, to } = found
      return {
        pos: from,
        end: to,
        above: true,
        create: (view) => previewView(view, found, props(), others),
      }
    },
    { hoverTime: 350 },
  )
}

function previewView(
  view: EditorView,
  found: SourcePreview,
  props: EditorProps,
  others: OtherNotes,
): TooltipView {
  const dom = document.createElement('div')
  dom.className = 'folio-source-preview'
  const host = document.createElement('div')
  host.className = `folio-rendered fr-hover-${found.kind}`
  dom.append(host)
  const { stop } = renderBlock(host, {
    kind: found.kind,
    source: found.source,
    props,
    others,
    interact: (action) => {
      if (action !== 'select') return
      view.dispatch({ selection: { anchor: found.from, head: found.to }, userEvent: 'select' })
      view.focus()
    },
    connect: (signal) =>
      view.plugin(liveData)?.connect(signal, found.kind === 'interactive' ? found.target : undefined),
  })
  return {
    dom,
    destroy: stop,
    getCoords() {
      const start = view.coordsAtPos(found.from, 1),
        end = view.coordsAtPos(found.to, -1)
      const block = found.kind === 'mermaid' || found.kind === 'interactive' || found.kind === 'view'
      if (!start || !end || !block) return start ?? end ?? new DOMRect(-1e4, -1e4, 0, 0)
      const left = view.contentDOM.getBoundingClientRect().left + 4
      return { left, right: left, top: start.top, bottom: end.bottom }
    },
  }
}
