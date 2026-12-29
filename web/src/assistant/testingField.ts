import { EditorView } from '@codemirror/view'
import { act } from 'react'

// What the tests of the field for a message share, in the chat and in comments.

/** Types a text key by key. */
export async function typeInto(field: HTMLElement, text: string) {
  const view = EditorView.findFromDOM(field)!
  for (const key of text)
    await act(async () => {
      const { from, to } = view.state.selection.main
      const insert = () => view.state.update(view.state.replaceSelection(key), { userEvent: 'input.type' })
      const handled = view.state
        .facet(EditorView.inputHandler)
        .some((handler) => handler(view, from, to, key, insert))
      if (!handled) view.dispatch(insert())
    })
}

/** Pastes what was copied where the focus is: its files, and its text by type. */
export const paste = (files: File[], types: Record<string, string> = {}) =>
  act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const clipboardData = { files, getData: (type: string) => types[type] ?? '' }
    document.activeElement!.dispatchEvent(Object.assign(event, { clipboardData }))
  })

/** Presses a key where the focus is. */
export const press = (key: string, modifiers: KeyboardEventInit = {}) =>
  act(async () => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
    document.activeElement!.dispatchEvent(event)
  })
