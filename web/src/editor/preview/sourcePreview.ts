import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import type { EditorProps } from '../types'
import { equationAt } from '../equations/equation'
import { liveData, tableInput } from '../charts/liveData'
import { blockNames } from '../text/presentation'
import { renderBlock, type Block } from '../render/render'
import { linkUrl } from '../../markdown/nodes'
import { referenceTarget } from '../../markdown/references'
import { whileResting } from '../../ui/rest'
import { linkTarget } from '../../vault/links'
import { OtherNotes } from '../views/views'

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
        const url = linkUrl(node),
          key = node.getChild('LinkLabel')
        const target = url
          ? text(url.from, url.to)
          : referenceTarget(syntaxTree(state), state.doc, (key && text(key.from + 1, key.to - 1)) || label)
        if (!target) return null
        return {
          from,
          to,
          kind: 'embed',
          source: url ? text(from, to) : `![${label}](${target})`,
          target: linkTarget(target, false),
        }
      }
      case 'WikiEmbed': {
        const source = text(from, to)
        return { from, to, kind: 'embed', source, target: linkTarget(source.slice(3, -2), true).trim() }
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

// How far the preview is from the line under the mouse, and from the edges of the page.
const GAP = 8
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
  const card = document.createElement('div')
  card.className = 'folio-source-preview'
  card.role = 'tooltip'
  const host = document.createElement('div')
  host.className = `folio-rendered fr-hover-${found.kind}`
  card.append(host)

  const page = view.dom.getBoundingClientRect()
  const margins = view.state.facet(EditorView.scrollMargins).map((one) => one(view))
  const top = page.top + Math.max(0, ...margins.map((one) => one?.top ?? 0)),
    bottom = page.bottom - Math.max(0, ...margins.map((one) => one?.bottom ?? 0))
  // It goes below or above the line under the mouse, and is small enough to fit there.
  const above = line.top - top - GAP,
    below = bottom - line.bottom - 2 * GAP
  card.style.setProperty('--room', `${Math.min(MOST_HEIGHT, Math.max(above, below))}px`)
  const place = () => {
    const { offsetWidth: width, offsetHeight: height } = card
    const under = height <= below || (height > above && below > above)
    const left = Math.max(page.left + GAP, Math.min(x - 24, page.right - width - GAP))
    card.style.left = `${left - page.left}px`
    card.style.top = `${(under ? line.bottom + GAP : line.top - GAP - height) - page.top}px`
  }
  const observer = new ResizeObserver(place)
  view.dom.append(card)
  const { stop } = renderBlock(host, {
    kind: found.kind,
    source: found.source,
    props,
    others,
    interact: () => {},
    connect: (signal) =>
      view.plugin(liveData)?.connect(signal, found.kind === 'interactive' ? found.target : undefined),
    follow: (table, changed, signal) =>
      view.plugin(liveData)?.follow(() => ({ from: found.from, table: table() }), changed, signal),
    onShown: () => {
      place()
      card.classList.add('is-ready')
      observer.observe(card)
    },
  })
  shown.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      stop()
      card.remove()
    },
    { once: true },
  )
}
