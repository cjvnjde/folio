import { EditorView } from '@codemirror/view'
import { type ChangeDesc } from '@codemirror/state'
import TurndownService from 'turndown'
import type { EditorProps } from '../types'
import { dragLink } from './markdown'

const folio = 'application/x-folio-id'
const markdown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
})
markdown.addRule('strike', { filter: ['del', 's'], replacement: (content) => `~~${content}~~` })

function asMarkdown(html: string) {
  // Use an inert template, never a live DOM or a detached document that can
  // start remote requests. Turndown only sees cleaned, inert elements.
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  if (root.querySelector('.cm-content,.cm-line')) return ''
  root
    .querySelectorAll('head,style,script,iframe,form,object,embed,svg,link,meta,template')
    .forEach((el) => el.remove())
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const key = attr.name
      if (key === 'alt' || key === 'title') continue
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
      view.dispatch({
        changes: { ...span, insert },
        userEvent: 'input.upload',
        selection: follow ? { anchor: span.from + view.state.toText(insert).length } : undefined,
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
  return [
    EditorView.updateListener.of((update) => {
      if (update.docChanged && uploads.size) remap(update.changes)
    }),
    EditorView.domEventHandlers({
      keydown(event) {
        plainPaste =
          event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v'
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
      dragover(event) {
        const data = event.dataTransfer
        if (!data || !(data.types.includes(folio) || data.types.includes('Files'))) return false
        data.dropEffect = 'copy'
        return true
      },
      drop(event, view) {
        const data = event.dataTransfer
        if (!data) return false
        const id = data.getData(folio)
        if (!id && !data.files.length) return false
        const from = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
        if (id) {
          const item = props().entries.find((entry) => entry.id === id && !entry.deleted)
          if (!item || item.kind === 'folder') {
            props().onError('Drop a note or attachment here')
            return true
          }
          const insert = dragLink(item)
          view.dispatch({
            changes: { from, insert },
            selection: { anchor: from + insert.length },
            userEvent: 'input.drop',
            scrollIntoView: true,
          })
        } else {
          view.dispatch({ selection: { anchor: from } })
          void upload(view, Array.from(data.files), from)
        }
        view.focus()
        return true
      },
    }),
  ]
}
