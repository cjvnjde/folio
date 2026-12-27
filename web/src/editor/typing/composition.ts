import { EditorView } from '@codemirror/view'
import { spaceComposed } from '../marks/calloutEdits'
import { composing } from '../text/presentation'
import { begun, settle } from './literal'

// An input method writes a word in steps, such as an accent and then its letter, or a word on a
// phone. The rules for typing leave it alone until it is done.

// The browser can hand over the last change only after it said that it is done.
const finish = (view: EditorView) =>
  queueMicrotask(() => {
    const rest = settle(view.state)
    if (rest) view.dispatch(rest)
  })

// Drawing the text anew while an input method composes a word would end it.
export const composition = EditorView.domEventObservers({
  compositionstart(_, view) {
    view.dispatch({ effects: [composing.of(true), begun.of(null)] })
  },
  compositionend(_, view) {
    queueMicrotask(() => {
      if (!view.dom.isConnected) return
      view.dispatch({ effects: composing.of(false) })
      const title = spaceComposed(view.state)
      if (title) view.dispatch(title)
      finish(view)
    })
  },
})

/**
 * The same for Chrome on Android. The text comes through an object of its own there, which does
 * not mind when it is drawn anew, and the page hears nothing of it.
 */
export function followContext(view: EditorView) {
  const { editContext } = view.contentDOM as { editContext?: EventTarget | null }
  editContext?.addEventListener('compositionstart', () => view.dispatch({ effects: begun.of(null) }))
  editContext?.addEventListener('compositionend', () => finish(view))
}
