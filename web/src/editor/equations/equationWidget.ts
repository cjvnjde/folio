import { Prec } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import { loadPart } from '../../lib/lazyPart'
import { compile } from '../render/compile'
import { leaveEquation } from './equation'
import type { EquationEditor } from './equationEditor'
import { formula } from './formula'
import { revealBlock } from '../text/reveal'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import './equation.css'

export interface Point {
  x: number
  y: number
}

export interface EquationDescription {
  kind: 'math' | 'inlineMath'
  source: string
  /** Whether it has lines of its own, instead of being part of the text. */
  block: boolean
  /** How far the frames of collapsible blocks around it move it in. */
  inset: number
  props: EditorProps
}

// The field and its toolbar are only needed by those who write equations.
let part: typeof import('./equationEditor') | undefined
const load = async () => (part ??= await loadPart(import('./equationEditor')))

// Set while an equation of the note is opened, and not while a new one is put in.
let opening: { point?: Point; shown?: Node } | undefined

/** The formula that the note shows at a place. */
function shownAt(view: EditorView, from: number) {
  for (const body of view.contentDOM.querySelectorAll('.fr-widget:is(.fr-math, .fr-inlineMath) .fr-body')) {
    const host = body.closest('.folio-rendered, .folio-inline-rendered')
    if (host && view.posAtDOM(host) === from) return body.firstElementChild?.cloneNode(true)
  }
}

/** Opens an equation of the note, with the caret at the clicked point. */
export function editEquation(view: EditorView, { from, to }: Span, point?: Point) {
  opening = { point, shown: part ? undefined : shownAt(view, from) }
  // Undo in the note brings the caret back to where it is now: beside the equation.
  view.dispatch({ selection: { anchor: to }, effects: revealBlock.of(from + 1) })
  opening = undefined
  // Until the field is there, this keeps the keyboard of a phone open.
  if (!part) view.focus()
}

interface Opened {
  source: string
  editor?: EquationEditor
  /** What was typed before the field was there. */
  typed: string
  closing: AbortController
}
const opened = new WeakMap<HTMLElement, Opened>()

function stillLoading(view: EditorView) {
  const host = view.contentDOM.querySelector<HTMLElement>('.folio-equation')
  const one = host && opened.get(host)
  return one && !one.editor ? one : null
}

/** Keeps what is typed while the field is loading, which the note would get instead. */
export const typesEarly = Prec.highest([
  EditorView.inputHandler.of((view, _from, _to, text) => {
    const one = stillLoading(view)
    if (one) one.typed += text
    return !!one
  }),
  EditorView.domEventHandlers({
    keydown({ key }, view) {
      const one = /^(?:Enter|Escape|Tab|Backspace|Delete|Arrow\w+)$/.test(key) && stillLoading(view)
      if (!one) return false
      if (key === 'Enter' || key === 'Escape') one.typed += '\n'
      return true
    },
  }),
])

/** An equation that is being edited, as a formula and in its place in the note. */
export class OpenEquation extends WidgetType {
  constructor(readonly equation: EquationDescription) {
    super()
  }
  override eq({ equation }: OpenEquation) {
    return this.sameFrame(equation) && this.equation.source === equation.source
  }
  private sameFrame({ kind, block, inset }: EquationDescription) {
    return this.equation.kind === kind && this.equation.block === block && this.equation.inset === inset
  }
  override updateDOM(host: HTMLElement, _view: EditorView, previous: OpenEquation) {
    const one = opened.get(host)
    if (!one || !this.sameFrame(previous.equation)) return false
    one.source = this.equation.source
    one.editor?.receive(one.source)
    return true
  }
  toDOM(view: EditorView) {
    const { kind, block, inset, source } = this.equation
    const host = document.createElement(block ? 'div' : 'span')
    host.contentEditable = 'false'
    host.className = `${block ? 'folio-rendered' : 'folio-inline-rendered'} folio-equation`
    if (kind === 'math' && !block) host.classList.add('folio-equation-between')
    if (inset) {
      host.classList.add('folio-inset')
      host.style.setProperty('--inset', inset + 'px')
    }
    const one: Opened = { source, typed: '', closing: new AbortController() }
    opened.set(host, one)
    void this.open(host, one, view, opening)
    return host
  }
  private async open(host: HTMLElement, one: Opened, view: EditorView, from = opening) {
    const { kind, props } = this.equation
    const { signal } = one.closing
    try {
      if (!part) {
        // The formula stays on the page until the field takes its place.
        const picture = document.createElement('span')
        if (from?.shown) picture.append(from.shown)
        host.append(picture)
        void compile(kind, one.source, signal, props.dark)
          .then((html) => formula(picture, html, signal))
          .catch(() => {})
      }
      // CodeMirror puts the host on the page before this continues.
      const { EquationEditor } = await (part ?? load())
      if (signal.aborted) return
      one.editor = new EquationEditor({
        view,
        host,
        kind,
        source: one.source,
        isNew: !from,
        point: from?.point,
        dark: props.dark,
      })
      if (one.typed) one.editor.type(one.typed)
    } catch (error) {
      if (signal.aborted) return
      props.onError((error as Error).message)
      leaveEquation(view)
    }
  }
  override destroy(host: HTMLElement) {
    const one = opened.get(host)
    one?.closing.abort()
    one?.editor?.destroy()
  }
}
