import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { countColumn, EditorState, Text, Transaction, type TransactionSpec } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { isAfter } from './afterBlock'
import { hiddenAt } from './edges'
import { formatting, inMessage, showsMarkup } from '../text/presentation'
import { calloutTitleAt } from '../marks/callouts'
import { galleryAt, leaves, picturesOn } from '../media/gallery'
import { markdownSupport } from '../../markdown/grammar'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { forInputMethod } from '../../ui/inputMethod'
import { firstNumber, renumber, shiftLines, type Shifts } from './listIndent'
import { innerItem, isMarkers, itemColumn, picturesAlone, quoteMarks } from '../text/lists'
import { treeTo } from '../text/syntax'
import { ownMarkup, singleChange } from '../text/transactions'

// The spaces between the marks of a quote and the text of a list item in it.
function itemPad({ doc }: EditorState, item: SyntaxNode | null, marks: string) {
  const first = item && doc.lineAt(item.from)
  if (!item || !first || !/^[ \t>]*$/.test(doc.sliceString(first.from, item.from))) return ''
  return ' '.repeat(Math.max(0, itemColumn(doc, item) - countColumn(marks, 4)))
}

// The prefix that keeps a new line in the same block: the marks of the quotes around it, and
// the text column of its list item.
export function mediaPad(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const marks = quoteMarks(line.text)
  const start = marks.length + /^[ \t]*/.exec(line.text.slice(marks.length))![0].length
  const item = innerItem(syntaxTree(state).resolve(line.from + start, 1))
  return marks + itemPad(state, item, marks)
}

/** Whether a single line of Markdown contains only pictures (and nothing else). */
function isPictureLine(line: string) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('!')) return false
  return !!picturesOn(markdownSupport.language.parser.parse(trimmed), Text.of([trimmed]), 0)
}

// Images and embeds go on their own line, indented into the list item or
// quote they are placed in, and never split text into inline media.
// Pictures placed behind an existing picture or gallery join that gallery on the same line.
export function placeMedia(state: EditorState, from: number, to: number, text: string) {
  if (!text.startsWith('!')) return { changes: { from, to, insert: text }, anchor: from + text.length }
  const { doc } = state,
    line = doc.lineAt(from),
    end = doc.lineAt(to)
  const prefix = mediaPad(state, from)
  const before = doc.sliceString(line.from, from),
    after = doc.sliceString(to, end.to)
  const own = isMarkers(before)
  const firstLine = text.split('\n', 1)[0]
  if (from === to && !own && isPictureLine(firstLine)) {
    const pictures = picturesOn(treeTo(state, line.to), doc, from)
    if (pictures && from >= pictures[0].to && !pictures.some((one) => from > one.from && from < one.to)) {
      const start = from - /[ \t]*$/.exec(before)![0].length
      if (!/\S/.test(after)) {
        const head = ' ' + text.split('\n').join(state.lineBreak + prefix)
        return { changes: { from: start, to, insert: head }, anchor: start + head.length }
      }
      if (!text.includes('\n')) {
        const tail = to + /^[ \t]*/.exec(after)![0].length
        return { changes: { from: start, to: tail, insert: ` ${text} ` }, anchor: start + 1 + text.length }
      }
    }
  }
  const start = own ? from : from - /[ \t]*$/.exec(before)![0].length
  const head = (own ? '' : state.lineBreak + prefix) + text.split('\n').join(state.lineBreak + prefix)
  const rest = /\S/.test(after) ? state.lineBreak + prefix + after.replace(/^[ \t]+/, '') : ''
  return {
    changes: { from: start, to: rest ? end.to : to, insert: head + rest },
    anchor: start + head.length + (rest ? state.lineBreak.length + prefix.length : 0),
  }
}

// The pictures that have the line of a position for themselves. Where their Markdown shows,
// it is text like any other.
function picturesAt(state: EditorState, pos: number) {
  if (state.facet(inMessage)) return null
  const pictures = picturesAlone(syntaxTree(state), state.doc, pos)
  const open = state.facet(formatting)?.revealed
  return !pictures || (open && open.from <= pictures.to && open.to >= pictures.from) ? null : pictures
}

// Where text put at the edge of a hidden block, such as an image, a formula or
// a table, goes instead: a line next to the block, so the text never becomes
// part of the block's Markdown. A picture behind the mark of a list item or a quote
// leaves that to the text in front of it.
function beside(state: EditorState, pos: number, text: string) {
  const { doc, lineBreak } = state
  const line = doc.lineAt(pos)
  const media = picturesAt(state, pos)
  const closed = media ? pos === line.to : !!hiddenAt(state, pos, 'to')
  // Below a callout, the next line would still belong to it.
  const gap = !closed && isAfter(state, pos) ? lineBreak : ''
  const after = closed || !!gap
  if (!after && !(media ? pos <= media.from : hiddenAt(state, pos, 'from'))) return null
  const prefix = media ? mediaPad(state, pos) : ''
  const put = (from: number, before: string, behind = '') => ({
    after,
    changes: { from, insert: before + text + behind },
    selection: { anchor: from + before.length + text.length },
    // The marks of a quote stay marks. Others that are typed are only characters.
    annotations: ownMarkup.of({ before: before.length, after: behind.length }),
  })
  if (after) return put(pos, gap + lineBreak + prefix)
  if (!media) return put(pos, '', lineBreak)
  const marks = doc.sliceString(line.from, media.from)
  if (!marks.trim()) return put(line.from, prefix, lineBreak)
  return put(media.from, '', lineBreak + (/^[ \t>]*$/.test(marks) ? marks : prefix))
}

function typeBeside(view: EditorView, at: number, to: number, text: string) {
  const { state } = view
  if (at !== to || !text || text.includes('\n') || showsMarkup(state)) return false
  const { main } = state.selection
  // The browser shows the caret beside a hidden block on the next or previous
  // line and types there. Use the caret's actual position instead.
  const placed = beside(state, main.empty && main.head !== at ? main.head : at, text)
  if (!placed) return false
  const { changes, selection, annotations } = placed
  view.dispatch({ changes, selection, annotations, scrollIntoView: true, userEvent: 'input.type' })
  return true
}

const placed = /^input(?:\.(?:type|paste|drop|complete))?$/
// Text pasted or dropped at the edge of such a block gets its own line too.
// Source shows the Markdown as written, so text goes exactly where it is put.
export const besideBlocks = EditorState.transactionFilter.of((tr) => {
  const state = tr.startState
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!tr.docChanged || !state.facet(formatting) || tr.annotation(Transaction.remote) || !placed.test(event))
    return tr
  const change = singleChange(tr)
  if (!change?.insert || change.from !== change.to) return tr
  const move = beside(state, change.from, change.insert)
  // A line break on that side already keeps the text apart.
  if (!move || (move.after ? /^\r?\n/ : /\n[ \t>]*$/).test(change.insert)) return tr
  const [first, ...below] = change.insert.split('\n')
  if (event === 'input.paste' && move.after && isPictureLine(first)) {
    const { changes } = placeMedia(state, change.from, change.to, first.trim())
    // The lines below stay in the quote or the item already (see pastedLines).
    const insert = [changes.insert, ...below].join('\n')
    return {
      changes: { ...changes, insert },
      selection: { anchor: changes.from + insert.length },
      effects: tr.effects,
      userEvent: event,
      scrollIntoView: tr.scrollIntoView,
    }
  }
  return {
    changes: move.changes,
    selection: move.selection,
    annotations: move.annotations,
    effects: tr.effects,
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
  }
})

// What an empty line starts with: the quotes around it and its indentation, and the marker of
// its item or heading.
const bare =
  /^((?:[ \t]*>[ \t]?)*[ \t]*)((?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(?:\[[ xX]?\][ \t]*)?|#{1,6}[ \t]+)$/
const marked = /^(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]|\[[ xX]?\][ \t])/
// Whether a line is an item of a list, and a text starts with another one of the same kind.
const sameMark = (line: string, text: string) =>
  [/^[ \t>]*[-+*][ \t]/, /^[ \t>]*\d{1,9}[.)][ \t]/].some((mark) => mark.test(line) && mark.test(text))

// The numbers of a list that counts up, after items were pasted in place of one of them.
function countOn(state: EditorState, item: SyntaxNode | null, paste: TransactionSpec, pos: number) {
  const list = item?.parent
  if (list?.name !== 'OrderedList' || list.getChildren('ListItem').length < 2) return null
  const start = firstNumber(state, list)
  const { state: next } = state.update(paste, { filter: false })
  const itemAt = (at: number) => innerItem(treeTo(next, next.doc.length).resolveInner(at, 1))
  const now = itemAt(pos)?.parent
  if (start === undefined || now?.name !== 'OrderedList') return null
  const numbers = renumber(next, now, start)
  // Another digit moves the text of an item, and what is below that goes with it.
  const shifts: Shifts = new Map()
  for (const { from, to, insert } of numbers) {
    const first = next.doc.lineAt(from).number,
      last = next.doc.lineAt(itemAt(from)!.to).number
    for (let n = first + 1; n <= last; n++) shifts.set(n, insert.length - (to - from))
  }
  return { changes: [...numbers, ...shiftLines(next, shifts)], sequential: true }
}

// Lines that are pasted into a quote or a list item stay in it, also into code there. In an
// empty item, or at the start of a quote, they replace the marker by their own.
export const pastedLines = EditorState.transactionFilter.of((tr) => {
  const state = tr.startState
  const event = tr.annotation(Transaction.userEvent) ?? ''
  if (!/^input\.(?:paste|drop)$/.test(event) || !state.facet(formatting) || tr.annotation(Transaction.remote))
    return tr
  const change = singleChange(tr)
  // The title of a callout is one line.
  if (!change?.insert.trim() || calloutTitleAt(state, change.from) || isAfter(state, change.from)) return tr
  const line = state.doc.lineAt(change.from)
  const before = line.text.slice(0, change.from - line.from)
  const empty = !/\S/.test(state.sliceDoc(change.to, state.doc.lineAt(change.to).to))
  const block = enclosing(syntaxTree(state).resolveInner(change.from, -1), isOwnBlock)
  const own = !block && empty ? bare.exec(before) : null
  const marks = quoteMarks(before)
  let { from } = change
  let lines = change.insert.split('\n')
  let prefix = marks,
    end = marks
  const indent = /^[ \t]*/.exec(lines[0])![0]
  const first = lines[0].slice(indent.length)
  if (own && (own[2] ? marked.test(first) : own[1] && first.startsWith('>'))) {
    prefix = end = own[2] ? own[1] : own[1].slice(0, own[1].lastIndexOf('>'))
    from = line.from + prefix.length
    lines = lines.map((text) => (text.startsWith(indent) ? text.slice(indent.length) : text))
  } else {
    if (block) prefix += itemPad(state, innerItem(block.parent), marks)
    else if (own && !own[2]) prefix = own[1]
    // More items go below an item, and other text into it.
    else if (sameMark(before, first)) prefix = /^[ \t>]*/.exec(before)![0]
    else prefix = mediaPad(state, from)
    // What was copied from the same place has the marks and the spaces already.
    const rest = lines.slice(1).filter((text) => /\S/.test(text))
    const ready = rest.every((text) => /^[ \t]*>/.test(text) || text.startsWith(prefix))
    if (rest.length && ready) return tr
    if (block || !empty) end = prefix
  }
  const insert = lines
    .map((text, i) => {
      if (!i) return text
      return text ? prefix + text : i === lines.length - 1 ? end : prefix.trimEnd()
    })
    .join('\n')
  if (from === change.from && insert === change.insert) return tr
  const paste = {
    changes: { from, to: change.to, insert },
    selection: { anchor: from + insert.length },
    effects: tr.effects,
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
  }
  if (from === change.from || !/^\d/.test(first)) return paste
  const item = innerItem(syntaxTree(state).resolveInner(change.from, -1))
  const numbers = countOn(state, item, paste, from)
  return numbers ? [paste, numbers] : paste
})

// Backspace and Delete take one picture of a gallery, the selected one or the
// one beside the caret, with the space next to it. CodeMirror would delete the
// whole gallery, which is one hidden range to it.
export const galleryEdits = EditorState.transactionFilter.of((tr) => {
  const state = tr.startState
  if (!tr.isUserEvent('delete') || !state.facet(formatting) || tr.annotation(Transaction.remote)) return tr
  const { from, to, empty } = state.selection.main
  const pictures = galleryAt(syntaxTree(state), state.doc, from)
  if (!pictures) return tr
  const forward = empty && tr.isUserEvent('delete.forward')
  const index = empty
    ? forward
      ? 0
      : pictures.length - 1
    : pictures.findIndex((one) => one.from === from && one.to === to)
  if (index < 0) return tr
  const one = pictures[index]
  const change = singleChange(tr)
  if (!change || change.insert) return tr
  const inside = change.from >= pictures[0].from && change.to <= pictures.at(-1)!.to
  if (!inside || change.from > one.from || change.to < one.to) return tr
  const changes = leaves(pictures, index)
  return {
    changes,
    selection: { anchor: forward ? one.from : state.doc.lineAt(from).to - (changes.to - changes.from) },
    effects: tr.effects,
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
  }
})

export const edgeTyping = [
  EditorView.inputHandler.of(typeBeside),
  // A note with nothing but hidden blocks has no line the browser can type in,
  // so it drops the key. Only the key press itself still arrives.
  EditorView.domEventHandlers({
    // Typing over a selection makes the browser join its first and last line,
    // and it drops the hidden Markdown between them. Replace the text instead.
    beforeinput(event, view) {
      const { state } = view,
        text = event.data
      const { from, to } = state.selection.main
      if (event.inputType !== 'insertText' || !text || forInputMethod(event) || view.composing) return false
      if (event.target !== view.contentDOM || state.readOnly || state.selection.ranges.length !== 1)
        return false
      if (!state.facet(formatting) || state.doc.lineAt(from).to >= to) return false
      const insert = () =>
        state.update({ ...state.replaceSelection(text), userEvent: 'input.type', scrollIntoView: true })
      if (!state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert)))
        view.dispatch(insert())
      return true
    },
    keypress(event, view) {
      if (event.target !== view.contentDOM || view.contentDOM.querySelector('.cm-line')) return false
      if (view.state.readOnly || event.ctrlKey || event.metaKey || forInputMethod(event)) return false
      if (Array.from(event.key).length !== 1) return false
      const { from, to } = view.state.selection.main
      if (!typeBeside(view, from, to, event.key))
        view.dispatch(view.state.replaceSelection(event.key), {
          scrollIntoView: true,
          userEvent: 'input.type',
        })
      return true
    },
  }),
]
