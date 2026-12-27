import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { EditorState, Transaction } from '@codemirror/state'
import { isAfter } from './afterBlock'
import { hiddenAt } from './edges'
import { formatting } from '../text/presentation'
import { calloutTitleAt } from '../marks/callouts'
import { galleryAt, leaves } from '../media/gallery'
import { mediaLine } from '../../markdown/grammar'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import { listColumn } from '../text/lists'
import { singleChange } from '../text/transactions'

// The prefix that keeps a new line in the same block: a list item's text
// column, or the quote marks and indentation of the line.
export function mediaPad(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos)
  const space = /^[ \t]*/.exec(line.text)![0].length
  const column = listColumn(syntaxTree(state), state.doc, line.from + space)
  return column ? ' '.repeat(column) : /^[ \t]*(?:>[ \t]?)*/.exec(line.text)![0]
}

// Images and embeds go on their own line, indented into the list item or
// quote they are placed in, and never split text into inline media.
export function placeMedia(state: EditorState, from: number, to: number, text: string) {
  if (!text.startsWith('!')) return { changes: { from, to, insert: text }, anchor: from + text.length }
  const { doc } = state,
    line = doc.lineAt(from),
    end = doc.lineAt(to)
  const prefix = mediaPad(state, from)
  const before = doc.sliceString(line.from, from),
    after = doc.sliceString(to, end.to)
  const own = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?$/.test(before)
  const start = own ? from : from - /[ \t]*$/.exec(before)![0].length
  const head = (own ? '' : state.lineBreak + prefix) + text.split('\n').join(state.lineBreak + prefix)
  const rest = /\S/.test(after) ? state.lineBreak + prefix + after.replace(/^[ \t]+/, '') : ''
  return {
    changes: { from: start, to: rest ? end.to : to, insert: head + rest },
    anchor: start + head.length + (rest ? state.lineBreak.length + prefix.length : 0),
  }
}

// Where text put at the edge of a hidden block, such as an image, a formula or
// a table, goes instead: a line next to the block, so the text never becomes
// part of the block's Markdown.
function beside(state: EditorState, pos: number, text: string) {
  const line = state.doc.lineAt(pos)
  const media = mediaLine.test(line.text)
  const space = /^[ \t]*/.exec(line.text)![0].length
  const closed = media ? pos === line.to : !!hiddenAt(state, pos, 'to')
  // Below a callout, the next line would still belong to it.
  const gap = !closed && isAfter(state, pos) ? state.lineBreak : ''
  const after = closed || !!gap
  if (!after && !(media ? pos <= line.from + space : hiddenAt(state, pos, 'from'))) return null
  const prefix = media ? mediaPad(state, line.from) : ''
  const change = after
    ? { from: pos, insert: gap + state.lineBreak + prefix + text }
    : { from: media ? line.from : pos, insert: prefix + text + state.lineBreak }
  return { after, change, anchor: change.from + (after ? change.insert.length : prefix.length + text.length) }
}

function typeBeside(view: EditorView, at: number, to: number, text: string) {
  if (at !== to || !text || text.includes('\n')) return false
  const { state } = view
  const { main } = state.selection
  // The browser shows the caret beside a hidden block on the next or previous
  // line and types there. Use the caret's actual position instead.
  const placed = beside(state, main.empty && main.head !== at ? main.head : at, text)
  if (!placed) return false
  view.dispatch({
    changes: placed.change,
    selection: { anchor: placed.anchor },
    scrollIntoView: true,
    userEvent: 'input.type',
  })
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
  if (!move || (move.after ? /^\r?\n/ : /\n$/).test(change.insert)) return tr
  return {
    changes: move.change,
    selection: { anchor: move.anchor },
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

// Lines that are pasted into a quote stay in it, also into code there. In an empty item, or at
// the start of a quote, they replace the marker by their own.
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
  let { from } = change
  let lines = change.insert.split('\n')
  let prefix = /^(?:[ \t]*>[ \t]?)*/.exec(before)![0]
  const indent = /^[ \t]*/.exec(lines[0])![0]
  const first = lines[0].slice(indent.length)
  if (own && (own[2] ? marked.test(first) : own[1] && first.startsWith('>'))) {
    prefix = own[2] ? own[1] : own[1].slice(0, own[1].lastIndexOf('>'))
    from = line.from + prefix.length
    lines = lines.map((text) => (text.startsWith(indent) ? text.slice(indent.length) : text))
  } else if (lines.slice(1).every((text) => /^[ \t]*>/.test(text))) return tr
  if (!prefix && from === change.from) return tr
  const insert = lines
    .map((text, i) => (!i ? text : text || i === lines.length - 1 ? prefix + text : prefix.trimEnd()))
    .join('\n')
  return {
    changes: { from, to: change.to, insert },
    selection: { anchor: from + insert.length },
    effects: tr.effects,
    userEvent: event,
    scrollIntoView: tr.scrollIntoView,
  }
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
      if (event.inputType !== 'insertText' || !text || event.isComposing || view.composing) return false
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
      if (view.state.readOnly || event.ctrlKey || event.metaKey || event.isComposing) return false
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
