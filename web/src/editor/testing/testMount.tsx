import './testDom'
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { vi } from 'vitest'
import Editor from '../Editor'
import { RecentEditors } from '../recent'
import type { EditorHandle, EditorProps } from '../types'

// These tests tell React when to draw.
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

// For tests: opens a note the way the app does, and saves what is typed.
export async function openEditor(
  text: string,
  given: Partial<EditorProps> = {},
  recent = new RecentEditors(),
) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host),
    ref = createRef<EditorHandle>()
  const errors: string[] = []
  let props = {
    doc: { id: 'note', path: 'note.md', text, threads: [], kind: 'note' },
    source: false,
    revealMarkup: false,
    invisibles: false,
    spelling: 'browser',
    comments: true,
    dark: false,
    vimMode: false,
    entries: [],
    title: 'Note',
    pageTitle: () => 'Note',
    tags: async () => ({ tags: [], partial: false }),
    onChange(text) {
      props = { ...props, doc: { ...props.doc, text } }
    },
    onError: (message) => void errors.push(message),
    onSelection() {},
    onScroll() {},
    ...given,
  } as EditorProps
  const update = (next: Partial<EditorProps> = {}) =>
    act(async () => {
      props = { ...props, ...next }
      root.render(<Editor {...props} recent={recent} ref={ref} />)
    })
  await update()
  const view = EditorView.findFromDOM(host)!
  return {
    host,
    view,
    recent,
    errors,
    handle: ref.current!,
    // The text as the app got it.
    saved: () => props.doc.text,
    update,
    // The text changed elsewhere, on another device for example.
    receive: (text: string) => update({ doc: { ...props.doc, text } }),
    do: (action: (view: EditorView) => unknown) =>
      act(async () => {
        action(view)
      }),
    close: () =>
      act(async () => {
        root.unmount()
        host.remove()
      }),
  }
}

/** Presses a key in a note, with everything that the browser says about it. */
export const pressKey = (view: EditorView, key: string, held: KeyboardEventInit = {}) =>
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key, ...held, bubbles: true, cancelable: true }),
  )
