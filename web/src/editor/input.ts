import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { EditorState, Transaction, type ChangeDesc } from '@codemirror/state'
import TurndownService from 'turndown'
import type { EditorProps } from './types'
import { hiddenAt } from './edges'
import { formatting } from './presentation'
import { galleryAt, leaves } from './gallery'
import { mediaLine } from '../markdown/grammar'
import { listColumn } from './lists'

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
  const after = media ? pos === line.to : !!hiddenAt(state, pos, 'to')
  if (!after && !(media ? pos <= line.from + space : hiddenAt(state, pos, 'from'))) return null
  const prefix = media ? mediaPad(state, line.from) : ''
  const change = after
    ? { from: pos, insert: state.lineBreak + prefix + text }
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
  let count = 0,
    at = -1,
    text = ''
  tr.changes.iterChanges((from, to, _a, _b, insert) => {
    count += from === to ? 1 : 2
    at = from
    text = insert.toString()
  })
  if (count !== 1 || !text) return tr
  const move = beside(state, at, text)
  // A line break on that side already keeps the text apart.
  if (!move || (move.after ? /^\r?\n/ : /\n$/).test(text)) return tr
  return {
    changes: move.change,
    selection: { anchor: move.anchor },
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
  let only = true
  tr.changes.iterChanges((a, b, _a, _b, insert) => {
    only &&=
      a >= pictures[0].from && a <= one.from && b >= one.to && b <= pictures.at(-1)!.to && !insert.length
  })
  if (!only) return tr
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

const markdown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
})
markdown.addRule('strike', { filter: ['del', 's'], replacement: (content) => `~~${content}~~` })
markdown.addRule('underline', { filter: 'u', replacement: (content) => `<u>${content}</u>` })

export function asMarkdown(html: string) {
  // Use an inert template, never a live DOM or a detached document that can
  // start remote requests. Turndown only sees cleaned, inert elements.
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  if (root.querySelector('.cm-content,.cm-line')) return ''
  root
    .querySelectorAll('head,style,script,iframe,form,object,embed,svg,link,meta,template')
    .forEach((el) => el.remove())
  // Google Docs puts everything it copies in a <b> that isn't bold.
  for (const el of root.querySelectorAll<HTMLElement>('b,strong'))
    if (/^(?:normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...el.childNodes)
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const key = attr.name
      if (key === 'alt' || key === 'title') continue
      // The language of code, and the first number of a list.
      if ((key === 'class' && el.tagName === 'CODE') || (key === 'start' && el.tagName === 'OL')) continue
      if (
        (key === 'href' || key === 'src') &&
        !/^(?!(?:https?|mailto):)[a-z][\w+.\-]*:|^\/\/|[\u0000-\u001f]/i.test(attr.value.trim())
      )
        continue
      el.removeAttribute(key)
    }
    if (el.tagName === 'IMG' && !el.hasAttribute('src')) el.replaceWith(el.getAttribute('alt') ?? '')
  }
  return markdown.turndown(root)
}

export function clipboard(props: () => EditorProps) {
  const uploads = new Set<{ from: number; to: number }>()
  async function upload(view: EditorView, files: File[], from: number, to = from) {
    const span = { from, to }
    uploads.add(span)
    try {
      const insert = await props().onFiles(files)
      if (!insert || !view.dom.isConnected) return
      const follow = view.hasFocus && view.state.selection.main.head === span.to
      const placed = placeMedia(view.state, span.from, span.to, insert)
      view.dispatch({
        changes: placed.changes,
        userEvent: 'input.upload',
        selection: follow ? { anchor: placed.anchor } : undefined,
        scrollIntoView: follow,
      })
    } catch (error) {
      props().onError(error instanceof Error ? error.message : 'Could not upload files')
    } finally {
      uploads.delete(span)
    }
  }
  function remap(changes: ChangeDesc) {
    for (const span of uploads) {
      const changed = changes.touchesRange(span.from, span.to)
      span.to = changes.mapPos(span.to, 1)
      span.from = changed ? span.to : changes.mapPos(span.from, -1)
    }
  }
  let plainPaste = false
  const extension = [
    EditorView.updateListener.of((update) => {
      if (update.docChanged && uploads.size) remap(update.changes)
    }),
    EditorView.domEventHandlers({
      keydown(event) {
        plainPaste = event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v'
      },
      keyup() {
        plainPaste = false
      },
      paste(event, view) {
        const data = event.clipboardData
        if (!data) return false
        const { from, to } = view.state.selection.main
        if (data.files.length) {
          void upload(view, Array.from(data.files), from, to)
          return true
        }
        if (plainPaste) return false
        let insert = data.getData('text/markdown')
        if (!insert) {
          const html = data.getData('text/html')
          if (!html || html.length > 500_000) return false
          insert = asMarkdown(html)
        }
        if (!insert) return false
        view.dispatch({
          ...view.state.replaceSelection(insert),
          userEvent: 'input.paste',
          scrollIntoView: true,
        })
        return true
      },
    }),
  ]
  return { extension, upload }
}
