import { isolateHistory } from '@codemirror/commands'
import { EditorView, WidgetType } from '@codemirror/view'
import type { EditorProps } from '../types'
import { renderBlock } from './render'

function edit(view: EditorView, host: HTMLElement) {
  const anchor = view.posAtDOM(host)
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
        changes: {
          from,
          to: view.state.doc.sliceString(from, from + 1) === ']' ? from : from + 1,
          insert: box.checked ? 'x' : ' ',
        },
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
