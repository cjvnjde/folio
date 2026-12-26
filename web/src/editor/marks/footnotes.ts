import { isolateHistory } from '@codemirror/commands'
import { EditorState, Transaction, type ChangeSpec } from '@codemirror/state'
import {
  footnoteMarkers,
  footnoteText,
  footnoteTexts,
  nextNumber,
  type Footnote,
} from '../../markdown/footnotes'
import { changesBetween } from '../text/buffer'
import { formatting } from '../text/presentation'
import { treeTo } from '../text/syntax'
import type { Span } from '../text/textChanges'
import { singleChange, type Filtered } from '../text/transactions'

// Changes the texts of footnotes together with their markers. An edit only touches the
// lines it is about, since other apps wrote some of them in their own way.

const wholeTree = (state: EditorState) => treeTo(state, state.doc.length)

/** What the box shows for a footnote. */
export const readFootnote = (state: EditorState, label: string) =>
  footnoteText(wholeTree(state), state.doc, label)
    ?.lines.map(({ text }) => text)
    .join('\n')
    .trim() ?? ''

/** The label for one more footnote. */
export const newLabel = (state: EditorState) => String(nextNumber(wholeTree(state), state.doc))

const linesOf = (text: string) => text.split('\n').map((line) => line.trimEnd())

// Goes below the last text that is there, or to the end of the note.
function addText(state: EditorState, label: string, text: string, after: number) {
  const { doc } = state
  const last = footnoteTexts(wholeTree(state), doc).findLast(
    ({ from, prefix }) => !prefix && doc.lineAt(from).from === from,
  )
  const end = Math.max(after, doc.toString().trimEnd().length)
  const lines = linesOf(text).map((line, i) => (i && line ? '    ' + line : line))
  return {
    from: last?.to ?? doc.lineAt(end).to,
    insert: `${last ? '\n' : '\n\n'}[^${label}]: ${lines.join('\n')}`,
  }
}

function changeText({ doc }: EditorState, { start, to, prefix, lines }: Footnote, text: string) {
  const next = linesOf(text)
  const written = next.map((line, i) => {
    if (!i) return (/[ \t]/.test(doc.sliceString(start - 1, start)) ? '' : ' ') + line
    // What stays keeps the way it is written, seen from the start or the end.
    const old = [lines[i], lines[i + lines.length - next.length]].find(
      (one) => one && one !== lines[0] && one.text === line,
    )
    return old?.raw ?? (line ? (prefix && prefix + ' ') + '    ' + line : prefix)
  })
  const changes: ChangeSpec[] = []
  changesBetween(doc.sliceString(start, to), written.join('\n')).iterChanges((from, to, _a, _b, insert) =>
    changes.push({ from: start + from, to: start + to, insert }),
  )
  return changes
}

// Takes the text away with its line, and with the gap above it if nothing else needs that.
function removeText({ doc }: EditorState, { from, to }: Footnote): Span {
  const first = doc.lineAt(from).number,
    last = doc.lineAt(to).number
  const isBlank = (n: number) => n < 1 || n > doc.lines || !doc.line(n).text.trim()
  let above = first - 1
  if (isBlank(above) && isBlank(last + 1)) while (above > 0 && isBlank(above)) above--
  if (above > 0) return { from: doc.line(above).to, to }
  return { from: 0, to: Math.min(doc.length, to + 1) }
}

// The texts that nothing leads to when the markers in a range are gone.
function unusedTexts(state: EditorState, { from, to }: Span): ChangeSpec[] {
  const tree = wholeTree(state)
  const markers = footnoteMarkers(tree, state.doc)
  const name = ({ label }: { label: string }) => label.toLowerCase()
  const kept = new Set(markers.filter((one) => one.to <= from || one.from >= to).map(name))
  const gone = new Set(markers.filter((one) => one.from >= from && one.to <= to).map(name))
  return footnoteTexts(tree, state.doc)
    .filter((one) => gone.has(name(one)) && !kept.has(name(one)))
    .filter((one) => one.to < from || one.from > to)
    .map((one) => removeText(state, one))
}

/** Where a new marker goes, and what follows it there. */
export interface Place extends Span {
  gap: string
}

/** Adds a footnote with its text. */
export function addFootnote(state: EditorState, { from, to, gap }: Place, text: string) {
  const label = newLabel(state)
  const mark = `[^${label}]`
  const added = addText(state, label, text, to)
  const changes = state.changes([{ from, to, insert: mark + gap }, added])
  // Its text can be above the marker.
  return { changes, end: changes.mapPos(from, -1) + mark.length, textEnd: changes.mapPos(added.from, 1) }
}

/** Changes the text behind a marker. Without any text the footnote goes. */
export function changeFootnote(state: EditorState, marker: Span & { label: string }, text: string) {
  const old = footnoteText(wholeTree(state), state.doc, marker.label)
  const changes = state.changes(
    !text
      ? [{ from: marker.from, to: marker.to }, ...unusedTexts(state, marker)]
      : old
        ? changeText(state, old, text)
        : addText(state, marker.label, text, marker.to),
  )
  return { changes, end: changes.mapPos(marker.to, -1) }
}

/** Takes the text of a footnote along when a key deletes its marker. */
export const footnoteDeletes = EditorState.transactionFilter.of((tr): Filtered => {
  const state = tr.startState
  if (!/^delete\.(?:back|for)ward$/.test(tr.annotation(Transaction.userEvent) ?? '')) return tr
  if (!state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  const change = singleChange(tr)
  if (!change || change.insert || !state.sliceDoc(change.from, change.to).includes('[^')) return tr
  const changes = unusedTexts(state, change)
  return changes.length ? [tr, { changes, annotations: isolateHistory.of('full') }] : tr
})
