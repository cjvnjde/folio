import { isolateHistory } from '@codemirror/commands'
import { WidgetType, type EditorView } from '@codemirror/view'
import { keys } from '../ui/shortcuts'
import { icon, type IconName } from './icons'
import type { EditorProps } from './types'

export class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  override eq(other: Checkbox) {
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
    // A fixed width in em, such as the list columns a marker stands for.
    readonly width = 0,
  ) {
    super()
  }
  override eq(other: SymbolWidget) {
    return this.name === other.name && this.label === other.label && this.width === other.width
  }
  toDOM(view: EditorView) {
    const span = document.createElement('span')
    span.className = `folio-${this.name}`
    if (this.width) {
      span.classList.add('folio-marker')
      span.style.width = this.width + 'em'
    }
    span.textContent = this.label
    // The caret shows the Markdown behind the symbol.
    span.onclick = () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(span) }, scrollIntoView: true })
      view.focus()
    }
    return span
  }
}

export class CalloutIcon extends WidgetType {
  constructor(readonly name: IconName) {
    super()
  }
  override eq(other: CalloutIcon) {
    return this.name === other.name
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'callout-icon'
    span.append(icon(this.name))
    return span
  }
  override ignoreEvent() {
    return false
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
  override eq(other: OpenLink) {
    return this.target === other.target && this.wiki === other.wiki
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folio-open-link'
    button.title = `Open ${this.target} (${keys('Mod-Enter')})`
    button.textContent = 'Open'
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => this.open(this.target, this.wiki)
    return button
  }
}
