import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { fillTemplate, readTemplate, templates } from '../../vault/templates'
import { pageTitle } from '../../vault/titles'
import { templateEdit } from './blanks'
import { renderVersion } from '../render/render'
import type { TemplateCommands } from './slash'
import type { EditorProps } from '../types'

// Draws the text a template would add, without its properties.
export function previewTemplate(host: HTMLElement, entry: Entry, props: EditorProps) {
  const controller = new AbortController()
  const { doc, read } = props
  readTemplate(entry, doc.path, read).then(
    (text) => {
      if (controller.signal.aborted) return
      const { body } = fillTemplate(text, { title: pageTitle(props.pageTitle()) })
      const stop = renderVersion(host, { ...props, doc: { ...doc, text: body } })
      controller.signal.addEventListener('abort', stop)
    },
    // Choosing it tells what is wrong.
    () => {},
  )
  return () => controller.abort()
}

// The templates of the "/" menu.
export function templateCommands(props: () => EditorProps): TemplateCommands {
  return {
    list() {
      const { entries, doc } = props()
      return templates(entries).filter((entry) => entry.id !== doc.id)
    },
    async insert(view, entry, typed) {
      const { doc, read } = props()
      const command = typed && view.state.sliceDoc(typed.from, typed.to)
      try {
        const text = await readTemplate(entry, doc.path, read)
        // The note was closed or edited while the template was read.
        if (!view.dom.isConnected || (typed && view.state.sliceDoc(typed.from, typed.to) !== command)) return
        const end = view.state.doc.length
        const title = pageTitle(props().pageTitle())
        view.dispatch(templateEdit(view.state, text, { title }, typed ?? { from: end, to: end }))
        view.focus()
      } catch (error) {
        props().onError(errorMessage(error))
      }
    },
    // The menu places it once, so wait for its size.
    preview: (entry) => () =>
      new Promise((resolve) => {
        const dom = document.createElement('div')
        dom.className = 'fr-widget'
        const destroy = previewTemplate(dom, entry, props())
        new MutationObserver((_, observer) => {
          observer.disconnect()
          resolve({ dom, destroy })
        }).observe(dom, { childList: true })
      }),
  }
}
