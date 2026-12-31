import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, showTooltip, type Tooltip } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { onLeave } from '../../lib/leaving'
import { followsMarker, startsText, type FootnoteMarker } from '../../markdown/footnotes'
import { isOwnBlock, isRaw } from '../../markdown/nodes'
import { forInputMethod } from '../../ui/inputMethod'
import { hiddenAt, pastPrefix } from '../typing/edges'
import { leaveEquation } from '../equations/equation'
import { addFootnote, changeFootnote, newLabel, readFootnote, type Place } from './footnotes'
import { FootnoteNumber } from '../preview/inlineWidgets'
import { lineMarkers } from '../text/lists'
import { buffer } from '../text/buffer'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'
import './footnoteBox.css'

// The box at the number of a footnote, to write its text in. The note changes when the
// box closes, in one step.

interface Box {
  // Where the number is, or where it will be with a new footnote.
  at: Place & { label: string }
  isNew: boolean
  tooltip: Tooltip
}

const setBox = StateEffect.define<Box | null>()

export const footnoteBox = StateField.define<Box | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setBox)) return effect.value
    if (!value || !tr.docChanged) return value
    const { at, isNew, tooltip } = value
    const from = tr.changes.mapPos(at.from, 1),
      to = Math.max(from, tr.changes.mapPos(at.to, -1))
    // An edit from elsewhere can take the number away.
    if (!isNew && tr.newDoc.sliceString(from, to) !== `[^${at.label}]`) return null
    return { at: { ...at, from, to }, isNew, tooltip: { ...tooltip, pos: from } }
  },
  provide: (field) => [
    showTooltip.from(field, (box) => box?.tooltip ?? null),
    EditorView.decorations.compute([field], (state) => {
      const box = state.field(field)
      if (!box?.isNew) return Decoration.none
      const { from, label } = box.at
      const widget = new FootnoteNumber(label, followsMarker(state.doc, from))
      return Decoration.set(Decoration.widget({ widget, side: 1 }).range(from))
    }),
  ],
})

function openBox(view: EditorView, at: Box['at'], isNew: boolean) {
  const before = isNew ? '' : readFootnote(view.state, at.label)
  const create: Tooltip['create'] = () => {
    const dom = document.createElement('div')
    dom.className = 'folio-footnote-box'
    const input = document.createElement('textarea')
    input.rows = 1
    input.value = before
    input.placeholder = 'Text of the footnote'
    input.setAttribute('aria-label', `Footnote ${at.label}`)
    input.enterKeyHint = 'done'
    dom.append(input)

    function shown() {
      const box = view.state.field(footnoteBox)
      return box?.tooltip.create === create ? box : null
    }
    function typed({ at }: Box) {
      const text = input.value.trim()
      if (text === before) return null
      return isNew ? addFootnote(view.state, at, text) : changeFootnote(view.state, at, text)
    }
    function close(save: boolean, back: boolean) {
      const box = shown()
      if (!box) return
      const edit = save ? typed(box) : null
      view.dispatch({
        effects: setBox.of(null),
        ...(edit && {
          changes: edit.changes,
          annotations: isolateHistory.of('full'),
          userEvent: 'input.insert',
        }),
        selection: back ? { anchor: edit?.end ?? box.at.to } : undefined,
      })
      if (back) view.focus()
    }
    input.onkeydown = (event) => {
      if (forInputMethod(event)) return
      const saves = event.key === 'Enter' && !event.shiftKey
      if (!saves && event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(saves, true)
    }
    // Another window can take the focus for a moment.
    input.onblur = () =>
      queueMicrotask(() => {
        if (dom.isConnected && document.hasFocus() && document.activeElement !== input) close(true, false)
      })
    // Out of sight it stays open: someone may be looking for what to write.
    const left = new AbortController()
    onLeave(
      () => close(true, false),
      left.signal,
      () => {
        const box = shown()
        const edit = box && typed(box)
        return edit ? view.state.update({ changes: edit.changes }).state.field(buffer).text : undefined
      },
    )
    return {
      dom,
      offset: { x: 0, y: 5 },
      resize: false,
      mount() {
        queueMicrotask(() => {
          if (!dom.isConnected) return
          input.focus({ preventScroll: true })
          input.setSelectionRange(before.length, before.length)
        })
      },
      destroy: () => left.abort(),
    }
  }
  view.dispatch({
    effects: [
      setBox.of({ at, isNew, tooltip: { pos: at.from, create } }),
      EditorView.scrollIntoView(at.from, { yMargin: 60 }),
    ],
  })
}

/** Opens the text of the footnote whose marker is at a position. */
export function editFootnote(view: EditorView, pos: number) {
  const marker = markerAt(view.state, pos)
  if (!marker) return false
  openBox(view, { ...marker, gap: '' }, false)
  return true
}

/** The marker in the text that starts or ends at a position. */
export function markerAt(state: EditorState, pos: number): FootnoteMarker | null {
  const tree = treeTo(state, Math.min(state.doc.length, pos + 1))
  for (const side of [1, -1] as const) {
    const { name, from, to } = tree.resolveInner(pos, side)
    if (name === 'Footnote' && !startsText(state.doc, from))
      return { label: state.sliceDoc(from + 2, to - 1), from, to }
  }
  return null
}

// Right behind the word before the caret or the end of the selection. Code and tables
// show a marker as it is written, so there is no place for one.
function place(state: EditorState): Place | null {
  let to = pastPrefix(state, state.selection.main.to)
  for (let node: SyntaxNode | null = treeTo(state, to).resolveInner(to, -1); node; node = node.parent) {
    const { name } = node
    if (isOwnBlock(name) || name === 'Frontmatter' || name === 'CommentBlock') return null
    const span = isRaw(name) || name === 'Link' || name === 'Image' || name === 'Footnote'
    if (span && node.from < to && to < node.to) to = node.to
  }
  if (hiddenAt(state, to, 'to') || hiddenAt(state, to, 'from')) return null
  const line = state.doc.lineAt(to)
  const before = line.text.slice(0, to - line.from)
  let first = line.from + lineMarkers.exec(before)![0].length
  state.facet(formatting)?.hidden.between(line.from, to, (_, end, { spec }) => {
    if (spec.guard === 'prefix' && end <= to) first = Math.max(first, end)
  })
  const from = Math.max(first, line.from + before.trimEnd().length)
  return { from, to, gap: from < to && /\S/.test(line.text.charAt(to - line.from)) ? ' ' : '' }
}

/** Adds a footnote at the caret. Where the Markdown shows, its text is written there. */
export function insertFootnote(view: EditorView) {
  leaveEquation(view)
  const { state } = view
  const at = place(state)
  if (!at) return view.focus()
  if (state.facet(formatting)) return openBox(view, { ...at, label: newLabel(state) }, true)
  const { changes, textEnd } = addFootnote(state, at, '')
  view.dispatch({
    changes,
    selection: { anchor: textEnd },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}
