import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { EditorView, WidgetType } from '@codemirror/view'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import type { Tree } from '@lezer/common'
import type { EditorProps } from '../types'
import { renderBlock } from './render'

function edit(view: EditorView, host: HTMLElement, offset = 0) {
  const anchor = Math.min(view.state.doc.length, view.posAtDOM(host) + offset)
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
  view.focus()
}

// CodeMirror can reuse DOM for an equivalent widget description.
const cleanup = new WeakMap<HTMLElement, () => void>()
export class Rendered extends WidgetType {
  constructor(
    readonly kind: Parameters<typeof renderBlock>[1],
    readonly source: string,
    readonly block: boolean,
    readonly props: EditorProps,
  ) {
    super()
  }
  eq(other: Rendered) {
    return (
      other.kind === this.kind &&
      other.source === this.source &&
      other.block === this.block &&
      other.props.dark === this.props.dark &&
      other.props.doc.path === this.props.doc.path &&
      other.props.allowedOrigins === this.props.allowedOrigins &&
      ((this.kind !== 'embed' && this.kind !== 'html' && this.kind !== 'table') ||
        other.props.entries === this.props.entries)
    )
  }
  toDOM(view: EditorView) {
    const host = document.createElement(this.block ? 'div' : 'span')
    host.contentEditable = 'false'
    host.className = this.block ? 'folio-rendered' : 'folio-inline-rendered'
    const resize = new ResizeObserver(() => view.requestMeasure())
    resize.observe(host)
    const stop = renderBlock(host, this.kind, this.source, this.props, () => edit(view, host))
    cleanup.set(host, () => {
      resize.disconnect()
      stop()
    })
    return host
  }
  destroy(host: HTMLElement) {
    cleanup.get(host)?.()
    cleanup.delete(host)
  }
}

export class CodePreview extends WidgetType {
  constructor(
    readonly code: string,
    readonly language: string,
    readonly start: number,
    readonly tree: Tree | null,
    readonly offset: number,
  ) {
    super()
  }
  eq(other: CodePreview) {
    return other.language === this.language && other.code === this.code && other.tree === this.tree
  }
  toDOM(view: EditorView) {
    const host = document.createElement('div'),
      bar = document.createElement('div')
    host.className = 'folio-code-preview'
    const pre = document.createElement('pre'),
      button = document.createElement('button')
    pre.tabIndex = 0
    button.type = 'button'
    button.textContent = 'Edit source'
    button.onclick = () => edit(view, host, this.offset)
    bar.append(this.language || 'Code', button)
    host.append(bar, pre)
    let last = 0
    highlightTree(
      syntaxTree(view.state),
      classHighlighter,
      (from, to, classes) => {
        const span = document.createElement('span')
        span.className = classes
        span.textContent = this.code.slice(from - this.start, to - this.start)
        pre.append(this.code.slice(last, from - this.start), span)
        last = to - this.start
      },
      this.start,
      this.start + this.code.length,
    )
    pre.append(this.code.slice(last))
    pre.ondblclick = () => edit(view, host, this.offset)
    return host
  }
}

export class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(other: Checkbox) {
    return other.checked === this.checked
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.className = 'folio-task'
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', this.checked ? 'Mark incomplete' : 'Mark complete')
    box.onmousedown = (event) => event.preventDefault()
    box.onchange = () => {
      const from = view.posAtDOM(box) + 1
      view.dispatch({
        changes: { from, to: from + 1, insert: box.checked ? 'x' : ' ' },
        annotations: isolateHistory.of('full'),
        userEvent: 'input.toggle',
      })
    }
    return box
  }
}

export class SymbolWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly label: string,
  ) {
    super()
  }
  eq(other: SymbolWidget) {
    return this.name === other.name && this.label === other.label
  }
  toDOM(view: EditorView) {
    const span = document.createElement('span')
    span.className = `folio-${this.name}`
    span.textContent = this.label
    span.onclick = () => edit(view, span)
    return span
  }
}

export class OpenLink extends WidgetType {
  constructor(
    readonly target: string,
    readonly wiki: boolean,
    readonly open: EditorProps['onLink'],
  ) {
    super()
  }
  eq(other: OpenLink) {
    return this.target === other.target && this.wiki === other.wiki
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folio-open-link'
    button.title = `Open ${this.target} (Ctrl/⌘ + Enter)`
    button.textContent = 'Open'
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => this.open(this.target, this.wiki)
    return button
  }
}
