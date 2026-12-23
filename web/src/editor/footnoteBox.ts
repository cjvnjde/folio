import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, showTooltip, type Tooltip } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { followsMarker, startsText, type FootnoteMarker } from '../markdown/footnotes'
import { isOwnBlock, isRaw } from '../markdown/nodes'
import { hiddenAt, pastPrefix } from './edges'
import { leaveEquation } from './equation'
import { addFootnote, changeFootnote, newLabel, readFootnote, type Place } from './footnotes'
import { FootnoteNumber } from './inlineWidgets'
import { formatting } from './presentation'
import { treeTo } from './syntax'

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

    function close(save: boolean, back: boolean) {
      const box = view.state.field(footnoteBox)
      if (box?.tooltip.create !== create) return
      const { state } = view
      const text = input.value.trim()
      const edit =
        !save || text === before
          ? null
          : isNew
            ? addFootnote(state, box.at, text)
            : changeFootnote(state, box.at, text)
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
      if (event.isComposing) return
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
  // The space after the marker of a list, a quote or a heading belongs to that.
  let first =
    line.from + /^[ \t>]*(?:(?:[-+*]|\d+[.)]|#{1,6})[ \t]+(?:\[[ xX]?\][ \t]+)?)?/.exec(before)![0].length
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
  const { changes } = addFootnote(state, at, '')
  view.dispatch({
    changes,
    // The text goes behind the last of the new markers.
    selection: { anchor: Math.max(...endsOf(changes)) },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}

function endsOf(changes: ReturnType<EditorState['changes']>) {
  const ends: number[] = []
  changes.iterChanges((_fromA, _toA, _fromB, to) => ends.push(to))
  return ends
}
