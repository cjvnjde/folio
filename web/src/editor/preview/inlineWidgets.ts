import { isolateHistory } from '@codemirror/commands'
import { WidgetType, type EditorView } from '@codemirror/view'
import { keys } from '../../ui/shortcuts'
import { openedAt } from '../parts/atMark'
import { iconButton, relabel } from '../parts/blockTools'
import { openCalloutMenu } from '../marks/CalloutMenu'
import { calloutStyle } from '../marks/callouts'
import { sourceIcon } from '../parts/sourceIcon'
import { Hint } from './hints'
import { symbolPlace } from './symbolClicks'
import type { EditorProps } from '../types'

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
    this.updateDOM(box)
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
  // The box keeps the focus when it is toggled.
  override updateDOM(box: HTMLElement) {
    ;(box as HTMLInputElement).checked = this.checked
    box.setAttribute('aria-label', this.checked ? 'Mark incomplete' : 'Mark complete')
    return true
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
    span.dataset.symbol = this.name
    if (this.width) {
      span.classList.add('folio-marker')
      span.style.width = this.width + 'em'
    }
    span.textContent = this.label
    // The caret is there since the press, except after a tap, which CodeMirror leaves to the browser.
    span.onclick = () => {
      if (!window.getSelection()?.isCollapsed) return
      const { main } = view.state.selection
      const anchor = symbolPlace(view, span)
      if (!main.empty || main.head !== anchor) view.dispatch({ selection: { anchor }, scrollIntoView: true })
      view.focus()
    }
    return span
  }
  override ignoreEvent({ type }: Event) {
    return type !== 'mousedown'
  }
}

/** A line that ends inside a cell of a table, where Markdown has no line breaks. */
export class LineBreak extends WidgetType {
  override eq() {
    return true
  }
  toDOM() {
    return document.createElement('br')
  }
  override ignoreEvent() {
    return false
  }
}

// Stands for the marker of a callout, and opens the list of its types.
export class CalloutIcon extends WidgetType {
  constructor(readonly name: string) {
    super()
  }
  override eq(other: CalloutIcon) {
    return this.name === other.name
  }
  toDOM(view: EditorView) {
    const { icon } = calloutStyle(this.name)
    const button = iconButton('Change type', icon, () => openCalloutMenu(view, button))
    button.className = 'callout-icon'
    button.setAttribute('aria-haspopup', 'menu')
    return button
  }
  // The list of types stays beside the button while it closes.
  override updateDOM(button: HTMLElement) {
    relabel(button, 'Change type', calloutStyle(this.name).icon)
    return true
  }
  override destroy(button: HTMLElement) {
    openedAt(button)?.close()
  }
}

// The name of a callout's type, in place of a title.
export class CalloutName extends Hint {
  constructor(
    name: string,
    readonly faint: boolean,
  ) {
    super(name)
  }
  override eq(other: CalloutName) {
    return super.eq(other) && other.faint === this.faint
  }
  override toDOM() {
    const label = document.createElement('span')
    label.className = 'callout-label' + (this.faint ? ' is-faint' : '')
    const name = document.createElement('span')
    name.className = 'callout-name'
    name.textContent = this.text
    label.append(name)
    return label
  }
}

// The number of a footnote in the text. A click on it opens what the footnote says.
export class FootnoteNumber extends WidgetType {
  constructor(
    readonly label: string,
    // Whether it comes right after another number.
    readonly next: boolean,
  ) {
    super()
  }
  override eq(other: FootnoteNumber) {
    return this.label === other.label && this.next === other.next
  }
  toDOM() {
    const number = document.createElement('span')
    number.className = 'folio-footnote' + (this.next ? ' is-next' : '')
    number.dataset.footnote = this.label
    number.role = 'button'
    number.setAttribute('aria-label', `Footnote ${this.label}`)
    number.textContent = this.label
    return number
  }
  override ignoreEvent() {
    return false
  }
}

// Stands before the name of a source.
export class SourceIcon extends WidgetType {
  constructor(readonly target: string) {
    super()
  }
  override eq(other: SourceIcon) {
    return this.target === other.target
  }
  toDOM() {
    const place = document.createElement('span')
    place.append(sourceIcon(this.target))
    return place
  }
}

// Stands for the text of a source that is only the address of its note.
export class SourceName extends WidgetType {
  constructor(readonly name: string) {
    super()
  }
  override eq(other: SourceName) {
    return this.name === other.name
  }
  toDOM() {
    const text = document.createElement('span')
    text.textContent = this.name
    return text
  }
  override ignoreEvent() {
    return false
  }
}

export class OpenLink extends WidgetType {
  constructor(
    readonly target: string,
    readonly wiki: boolean,
    readonly quote: string | undefined,
    readonly open: EditorProps['onLink'],
  ) {
    super()
  }
  override eq(other: OpenLink) {
    return this.target === other.target && this.wiki === other.wiki && this.quote === other.quote
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folio-open-link'
    button.title = `Open ${this.target} (${keys('Mod-Enter')})`
    button.textContent = 'Open'
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => this.open(this.target, this.wiki, undefined, this.quote)
    return button
  }
}
