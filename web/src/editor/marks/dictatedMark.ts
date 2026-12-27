import { isolateHistory } from '@codemirror/commands'
import {
  EditorSelection,
  EditorState,
  findClusterBreak,
  Transaction,
  type StateCommand,
  type TransactionSpec,
} from '@codemirror/state'
import { Direction, keymap, WidgetType, type Command, type EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { resolve } from '../../vault/links'
import type { Transcription } from '../../voice/voiceJobs'
import { openedAt } from '../parts/atMark'
import { iconButton } from '../parts/blockTools'
import { icon } from '../parts/icons'
import { lineMarkers } from '../text/lists'
import { formatting } from '../text/presentation'
import type { PreviewRanges } from '../preview/previewRanges'
import { openRecording } from './RecordingPopover'
import { singleChange, type Filtered } from '../text/transactions'
import type { EditorProps } from '../types'

// The small microphone after dictated text. In the Markdown it is a link to the recording,
// see vault/dictated.ts. It stays with its paragraph however much the words change: these
// rules keep the caret and ordinary keys in front of it.

interface Mark {
  /** With the space in front of the link. */
  from: number
  to: number
  /** Whether there is no text on its line. */
  alone: boolean
  /** Whether it is the last thing on its line. */
  ends: boolean
}

/** Draws the microphone in place of the link. */
export function drawMark(page: PreviewRanges, link: { from: number; to: number }, target: string) {
  const line = page.doc.lineAt(link.from)
  const before = line.text.slice(0, link.from - line.from)
  const start = lineMarkers.exec(before)![0].length
  const alone = !before.slice(start).trim()
  const ends = !line.text.slice(link.to - line.from).trim()
  const from = start < before.length && /[ \t]$/.test(before) ? link.from - 1 : link.from
  const { to } = link
  const [, length = ''] = / ([\d:]+)\]/.exec(page.text(link)) ?? []
  const widget = new Microphone(page.host.props, target, length, alone, to - from)
  page.replace(from, to, widget, false, undefined, { mark: { alone, ends } })
  const word = /\S{1,16}$/.exec(before.slice(start).trimEnd())
  if (word) page.together(line.from + start + word.index, to)
}

/** The microphone that starts or ends at a position, or that the position is in. */
export function markAround(state: EditorState, pos: number): Mark | undefined {
  let found: Mark | undefined
  state.facet(formatting)?.hidden.between(pos, pos, (from, to, { spec }) => {
    if (spec.mark) found = { from, to, ...spec.mark }
  })
  return found
}

function textStart(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  return line.from + lineMarkers.exec(line.text)![0].length
}

// Where typing goes that would otherwise be behind the microphone at the end of a line.
const inFront = (mark: Mark | undefined, pos: number) =>
  mark?.ends && !mark.alone && pos > mark.from ? mark.from : pos

function afterDelete(state: EditorState, { to }: Mark) {
  const line = state.doc.lineAt(to)
  if (to === line.to) return Math.min(state.doc.length, to + 1)
  return line.from + findClusterBreak(line.text, to - line.from)
}

function keepMark(tr: Transaction): Filtered {
  const { startState: state } = tr
  const live = state.facet(formatting)
  if (!live || state.selection.ranges.length !== 1 || tr.annotation(Transaction.remote)) return tr
  const { main } = state.selection
  const event = tr.annotation(Transaction.userEvent)
  const spec = { userEvent: event, scrollIntoView: tr.scrollIntoView, effects: tr.effects }

  if (!tr.docChanged) {
    if (!tr.selection?.main.empty || !tr.isUserEvent('select')) return tr
    const { head } = tr.selection.main
    const anchor = inFront(markAround(state, head), head)
    return anchor === head ? tr : { ...spec, selection: { anchor } }
  }
  const change = singleChange(tr)
  if (!change) return tr
  const { from, to, insert } = change
  const edit = (from: number, to: number, insert = '', caret = from + insert.length): TransactionSpec => ({
    ...spec,
    changes: { from, to, insert },
    selection: { anchor: caret },
  })
  const typed = event === 'input.type' || event === 'input.paste' || event === 'input'

  const deletes = !insert && (event?.startsWith('delete.') ?? false)
  const next = deletes ? markAround(state, to) : undefined
  if (next && to === next.from && !next.alone && from <= textStart(state, to)) {
    // The last word goes, and with it the space behind it.
    const line = state.doc.lineAt(to)
    if (from >= line.from) return edit(from, /\s/.test(line.text[to - line.from]) ? to + 1 : to)
  }

  if (main.empty) {
    const mark = markAround(state, main.head)
    if (!mark) return tr
    const link = mark.alone ? mark.from : mark.from + 1
    if (!tr.selection && from === to && from >= link && from <= mark.to)
      // Its words arrive while the caret waits for them.
      return [tr, { selection: { anchor: from + insert.trimEnd().length }, sequential: true }]
    if (typed && from === to && from === main.head && !insert.startsWith('\n')) {
      if (mark.alone) return edit(mark.from, mark.from, insert + ' ', mark.from + insert.length)
      const at = inFront(mark, from)
      return at === from ? tr : edit(at, at, insert)
    }
    if (event === 'delete.backward' || event === 'delete') {
      // With no words left there is nothing that it could stay with.
      if (mark.alone) return edit(mark.from, mark.to)
      if (to !== mark.to) return tr
      if (from < mark.from) return edit(from, mark.from)
      const line = state.doc.lineAt(from)
      const letter = line.from + findClusterBreak(line.text, from - line.from, false)
      return { ...spec, changes: { from: letter, to: from } }
    }
    if (event === 'delete.forward' && !mark.alone && from === mark.from)
      return { ...spec, changes: { from: mark.to, to: afterDelete(state, mark) }, selection: main }
    return tr
  }
  if (!typed && event !== 'delete.selection') return tr
  const mark = markAround(state, to)
  if (!mark || to !== mark.to || from >= mark.from) return tr
  // Other words for the same recording keep it. It goes when its whole paragraph does.
  const replaced = insert.trim() && !insert.includes(state.sliceDoc(mark.from, mark.to).trim())
  const kept = from > textStart(state, to) || (from >= state.doc.lineAt(to).from && replaced)
  return kept ? edit(from, mark.from, insert) : tr
}

// The caret in front of a microphone at the end of a line goes on behind it.
function step(view: EditorView, right: boolean, word: boolean) {
  const { state } = view
  const { head, empty } = state.selection.main
  const mark = markAround(state, head)
  if (!empty || !mark?.ends || mark.alone || head !== mark.from) return false
  if ((view.textDirectionAt(head) === Direction.LTR) !== right) return false
  const end = EditorSelection.cursor(mark.to)
  const next = word ? view.moveByGroup(end, right) : view.moveByChar(end, right)
  view.dispatch({ selection: { anchor: next.head }, userEvent: 'select', scrollIntoView: true })
  return true
}

/**
 * Enter starts a line behind the microphone and not in front of it. The commands work as if
 * the caret was there. Moving it first would leave it there after an undo.
 */
export const enterPastMark =
  (...commands: StateCommand[]): Command =>
  (view) => {
    const { state } = view
    const { head, empty } = state.selection.main
    const mark = markAround(state, head)
    if (!empty || !mark?.ends || head >= mark.to) return false
    const behind = state.update({ selection: { anchor: mark.to } }).state
    const dispatch = ({ changes, selection }: Transaction) =>
      view.dispatch({ changes, selection, scrollIntoView: true, userEvent: 'input', filter: false })
    return commands.some((command) => command({ state: behind, dispatch }))
  }

export const dictatedMarks = [
  EditorState.transactionFilter.of(keepMark),
  keymap.of([
    { key: 'ArrowRight', run: (view) => step(view, true, false) },
    { key: 'ArrowLeft', run: (view) => step(view, false, false) },
    { key: 'Ctrl-ArrowRight', mac: 'Alt-ArrowRight', run: (view) => step(view, true, true) },
    { key: 'Ctrl-ArrowLeft', mac: 'Alt-ArrowLeft', run: (view) => step(view, false, true) },
  ]),
]

// What it says while it has no words yet.
function status(now: Transcription | undefined) {
  if (!now) return ''
  if (now.state === 'failed') return 'Not transcribed'
  if (now.offline) return 'Waiting for a connection'
  const { progress = 0 } = now
  return `Transcribing…${progress > 0 && progress < 1 ? ` ${Math.round(progress * 100)}%` : ''}`
}

const shown = new WeakMap<HTMLElement, { widget: Microphone; draw: () => void; stop: () => void }>()

class Microphone extends WidgetType {
  readonly entry?: Entry
  constructor(
    readonly props: EditorProps,
    readonly target: string,
    readonly length: string,
    readonly alone: boolean,
    // The length of its Markdown.
    readonly size: number,
  ) {
    super()
    const found = resolve(target, false, props.doc.path, props.entries)
    if (found.length === 1) this.entry = found[0]
  }
  override eq(other: Microphone) {
    return (
      this.target === other.target &&
      this.length === other.length &&
      this.alone === other.alone &&
      this.size === other.size &&
      this.entry?.id === other.entry?.id &&
      this.entry?.path === other.entry?.path &&
      this.props.voice === other.props.voice
    )
  }
  toDOM(view: EditorView) {
    const host = document.createElement('span')
    host.className = 'folio-dictated'
    const button = iconButton('', 'microphone', () => open(view, host, button))
    button.className = 'folio-mic'
    button.setAttribute('aria-haspopup', 'dialog')
    host.append(button)
    const draw = () => {
      const { entry, length, alone, props } = shown.get(host)!.widget
      const now = entry && props.voice?.transcription(entry.id)
      const text = status(now) || (alone ? length || 'Recording' : '')
      const label = ['Recording', length, status(now)].filter(Boolean).join(' ')
      if (button.title === label && button.textContent === text) return
      button.title = label
      button.setAttribute('aria-label', label)
      button.classList.toggle('has-text', !!text)
      button.classList.toggle('is-running', !!now && now.state !== 'failed')
      button.classList.toggle('is-failed', now?.state === 'failed')
      button.replaceChildren(icon('microphone'), text)
    }
    const stop = this.props.voice?.subscribe(draw) ?? (() => {})
    shown.set(host, { widget: this, draw, stop })
    draw()
    return host
  }
  // Its player stays open while the text around it changes.
  override updateDOM(host: HTMLElement) {
    const state = shown.get(host)
    if (!state || state.widget.props.voice !== this.props.voice) return false
    state.widget = this
    state.draw()
    return true
  }
  override destroy(host: HTMLElement) {
    shown.get(host)?.stop()
    openedAt(host.querySelector('button')!)?.gone()
  }
}

function open(view: EditorView, host: HTMLElement, button: HTMLElement) {
  const { entry, alone, props } = shown.get(host)!.widget
  openRecording(view, button, {
    entry,
    props,
    // There must be no words that it would write a second time.
    transcribes: alone,
    remove() {
      const from = view.posAtDOM(host)
      if (entry) props.voice?.dismiss(entry.id)
      view.dispatch({
        changes: { from, to: from + shown.get(host)!.widget.size },
        annotations: isolateHistory.of('full'),
        userEvent: 'delete.recording',
      })
    },
  })
}

/** Opens the player of the microphone at the caret. */
export function openMark(view: EditorView, pos: number) {
  const mark = markAround(view.state, pos)
  if (!mark) return false
  for (const host of view.contentDOM.querySelectorAll<HTMLElement>('.folio-dictated'))
    if (view.posAtDOM(host) === mark.from) {
      host.querySelector('button')!.click()
      return true
    }
  return false
}
