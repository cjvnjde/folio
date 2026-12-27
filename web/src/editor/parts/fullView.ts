import { useSyncExternalStore } from 'react'
import type { EditorView } from '@codemirror/view'
import type { Frame, OpenFile } from '../../api'
import { forInputMethod } from '../../ui/inputMethod'
import { keyboardClosed } from '../../ui/typing'
import { appBars } from './toolbar'
import './fullView.css'

// A file of a note that covers its page: a canvas, a PDF, a table. All of them open, close and
// look alike. The chat of the note stays beside them or over them, and knows which one is open.

/** A place in a file. */
export interface FilePlace {
  page?: number
  /** Text to mark there. */
  words?: string
  /** A cell of a table, or the IDs of shapes of a canvas. */
  place?: string
  /** A detail of the page. */
  frame?: Frame
}

let current: FullView | undefined
const watchers = new Set<() => void>()
const tell = () => watchers.forEach((watcher) => watcher())
function setCurrent(view?: FullView) {
  current = view
  tell()
}
const watch = (watcher: () => void) => {
  watchers.add(watcher)
  return () => void watchers.delete(watcher)
}
/** The file that covers the page of the note, and what the owner looks at in it. */
export const openFileNow = () => current?.file
export const useOpenFile = () => useSyncExternalStore(watch, openFileNow)
/** Goes back from it to the note. */
export const leaveOpenFile = () => void current?.leave()

let bar: HTMLElement | null = null
/** Says where the header of the page has room for the tools of a file. */
export function setFullBar(place: HTMLElement | null) {
  bar = place
  tell()
}
/** Where the tools of a file go, until it is left. */
export const useFullBar = (page: FullView) =>
  useSyncExternalStore(watch, () => (current === page ? bar : null))

/** What covers the page of a note. It has the keyboard meanwhile, and the note is out of reach. */
export const coverOf = (note: EditorView) => (current?.note === note ? current : undefined)

/** The way to change a file while it covers a note, if its text can be changed there. */
export const editOpenFile = (id: string) => (current?.file.id === id ? current.edit : undefined)

export class FullView {
  readonly element = document.createElement('div')
  file: OpenFile
  /** What is in it takes the focus. */
  focus = () => this.element.focus({ preventScroll: true })
  /** Opens the search in it. */
  find?: () => void
  /** Asks the assistant about the words that are selected in it, if there are some. */
  quote?: () => boolean
  /** Goes to a place in the file. */
  show?: (place: FilePlace) => void
  /** Makes a change that the assistant wrote, as a step to undo, and waits until it is saved. */
  edit?: (change: (text: string) => string) => Promise<void>
  /**
   * Saves what changed. It fails when it can't be saved, and the view stays. `gone` says that
   * nothing shows the file any more, so nobody can change it until it can be saved.
   */
  close?: (gone?: boolean) => Promise<unknown>

  private isOpen = true
  private readonly over = new AbortController()
  private readonly followers = new Set<() => void>()

  /** Covers the page of the note. */
  constructor(
    readonly note: EditorView,
    id: string,
    label: string,
  ) {
    this.file = { id }
    const { element } = this
    element.className = 'full-view'
    element.role = 'group'
    element.ariaLabel = label
    element.tabIndex = -1
    element.style.setProperty('--bar', appBars(note).top + 'px')
    // What is open can have an editor of its own, which must not look like the note.
    const page = note.dom.closest('.folio-editor') ?? note.dom
    page.after(element)
    // Nothing can be written into the note while nobody sees it.
    note.dom.inert = true
    // What is in it comes first, such as a menu or a search that closes.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || forInputMethod(event)) return
      if (!element.contains(event.target as Node)) return
      event.preventDefault()
      event.stopPropagation()
      void this.leave()
    }
    element.parentElement!.addEventListener('keydown', escape, { signal: this.signal })
    // Another note takes the place of this one.
    const gone = new ResizeObserver(() => {
      if (note.dom.isConnected) return
      if (this.isOpen) void this.close?.(true).catch(() => {})
      this.isOpen = false
      this.end()
    })
    gone.observe(note.dom)
    this.signal.addEventListener('abort', () => gone.disconnect())
    setCurrent(this)
  }

  /** Ends when nothing of it is on the page any more. */
  get signal() {
    return this.over.signal
  }

  /** Tells the chat what the owner looks at. */
  look(at: Omit<OpenFile, 'id'>) {
    const next = { ...this.file, ...at }
    if (next.page === this.file.page && next.selected === this.file.selected) return
    this.file = next
    tell()
  }

  /** Calls back when the text of the note, or something else in the vault, has changed. */
  follow = (follower: () => void) => {
    this.followers.add(follower)
    return () => void this.followers.delete(follower)
  }
  changed() {
    this.followers.forEach((follower) => follower())
  }

  /** Goes back to the note. Tells whether that worked. */
  leave = async () => {
    if (!this.isOpen) return false
    const { note } = this
    this.isOpen = false
    this.freeze(true)
    try {
      await this.close?.()
    } catch {
      // The changes are nowhere else.
      this.freeze(false)
      this.isOpen = true
      return false
    }
    // The next file has the same place in the header.
    if (bar) bar.inert = false
    note.dom.inert = false
    this.forget()
    void this.fade()
    return true
  }

  private freeze(inert: boolean) {
    this.element.inert = inert
    if (bar) bar.inert = inert
  }

  private async fade() {
    const { element, note } = this
    element.classList.add('is-leaving')
    await Promise.allSettled(element.getAnimations().map(({ finished }) => finished))
    this.end()
    // Another file can have taken its place. A phone would open its keyboard.
    if (!current && !keyboardClosed()) note.focus()
  }

  private forget() {
    if (current === this) setCurrent()
  }

  private end() {
    this.forget()
    this.element.remove()
    this.over.abort()
  }
}
