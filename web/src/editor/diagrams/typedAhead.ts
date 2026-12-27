import type { EditorView } from '@codemirror/view'
import { forInputMethod } from '../../ui/inputMethod'

/** How the typing of a text ends. */
export interface End {
  keeps: boolean
  withMod: boolean
}
/** A text that was typed, and how that ended if it did. */
export interface Typed {
  text: string
  end?: End
}

/** What a key does with a text that is being typed, if it ends that. */
export function endOf({
  key,
  shiftKey,
  metaKey,
  ctrlKey,
}: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey'>): End | undefined {
  if (key !== 'Escape' && key !== 'Tab' && (key !== 'Enter' || shiftKey)) return
  return { keeps: key !== 'Escape', withMod: metaKey || ctrlKey }
}

/**
 * Takes what is typed for a new part of a diagram until that is drawn and the field for its
 * text opens. Without it, the keys would go to what had the focus before.
 */
export class TypedAhead {
  /** How many changes are under way that open a field at their end. */
  waits = 0
  private readonly ended: Typed[] = []
  private readonly field = document.createElement('textarea')

  constructor(view: EditorView) {
    const { field } = this
    field.className = 'typed-ahead'
    field.autocapitalize = 'sentences'
    field.autocomplete = 'off'
    field.ariaLabel = 'Text'
    field.addEventListener('keydown', (event) => {
      event.stopPropagation()
      const end = forInputMethod(event) ? undefined : endOf(event)
      if (!end) return
      event.preventDefault()
      this.ended.push({ text: field.value, end })
      field.value = ''
    })
    view.dom.append(field)
    this.focus()
  }

  focus() {
    this.field.focus({ preventScroll: true })
  }
  get hasFocus() {
    return document.activeElement === this.field
  }
  /** The first text that no field has taken yet. */
  next(): Typed {
    return this.ended.shift() ?? { text: this.field.value }
  }
  /** Whether the next part was wanted when nothing was being typed. */
  wantsNext() {
    const [first] = this.ended
    const wants = !!first && !first.text && !!first.end?.keeps && first.end.withMod
    if (wants) this.ended.shift()
    return wants
  }
  remove() {
    this.field.remove()
  }
}
