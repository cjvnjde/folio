import { useSyncExternalStore } from 'react'
import type { EditorView } from '@codemirror/view'
import type { Document, Entry, Frame, OpenFile } from '../../api'
import type { Quoted } from '../../markdown/passages'
import type { Vault } from '../../sync/types'
import { forInputMethod } from '../../ui/inputMethod'
import { keyboardClosed } from '../../ui/typing'
import { workspace } from '../text/presentation'
import { appBars } from './toolbar'
import './fullView.css'

// A file at full size: a canvas, a PDF, a table. It covers the page of its note, or has a page of
// its own. All of them open, close and look alike. The chat stays beside them or over them, and
// knows which one is open.

/** A place in a file. */
export interface FilePlace {
  page?: number
  /** Text to mark there. */
  words?: string
  /** Someone searched for these words, so each place counts, also of only one of them. */
  searched?: boolean
  /** A cell of a table, or the IDs of shapes of a canvas. */
  place?: string
  /** A detail of the page. */
  frame?: Frame
  /** Opens the file's search panel, pre-filled with this query (empty for blank). */
  find?: string
}

/** What a file gets from the app, or from the note that it covers. */
export interface FileProps extends Pick<Vault, 'assetURL' | 'openAsset' | 'editAsset'> {
  /** The note below it, if there is one. */
  doc?: Pick<Document, 'path'>
  entries: Entry[]
  dark: boolean
  vimMode: boolean
  onSave: () => void
  onError: (message: string) => void
  /** Opens a link. `words` are those that it cites. */
  onLink: (target: string, wiki: boolean, sourcePath?: string, words?: string) => void
  /** Stores one file beside the other attachments of the note, or of the file on its own page. */
  onUpload: (file: File) => Promise<Entry>
  // Comments are AI threads. Without AI, hide every way to start one.
  comments: boolean
  /** Asks it about a part of the file. */
  onFilePassage?: (part: Quoted) => void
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
/** The file that is open at full size, and what the owner looks at in it. */
export const openFileNow = () => current?.file
export const useOpenFile = () => useSyncExternalStore(watch, openFileNow)
/** Goes back from it to the note, and resolves once it is closed. */
export const leaveOpenFile = () => current?.leave?.()
/** Asks the assistant about what is selected in it, if there is something. */
export const quoteOpenFile = () => !!current?.quote?.()
/** Opens the search in it. */
export const findInOpenFile = (query?: string) => current?.find?.(query)
/** What the app gives it, as it is now. */
export const useFileProps = (page: FullView) => useSyncExternalStore(page.follow, page.props)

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
export const coverOf = (note: EditorView) =>
  current instanceof Cover && current.note === note ? current : undefined

/** The way to change a file while it is open at full size, if its text can be changed there. */
export const editOpenFile = (id: string) => (current?.file.id === id ? current.edit : undefined)

/** A file at full size. On a page of its own, it is there until that page goes. */
export class FullView {
  readonly element = document.createElement('div')
  /** The note that it covers, if there is one. */
  readonly note?: EditorView
  file: OpenFile
  /** What is in it takes the focus. */
  focus = () => this.element.focus({ preventScroll: true })
  /** Opens the search in it. */
  find?: (query?: string) => void
  /** Asks the assistant about what is selected in it, if there is something. */
  quote?: () => boolean
  /** Makes a change that the assistant wrote, as a step to undo, and waits until it is saved. */
  edit?: (change: (text: string) => string) => Promise<void>
  /**
   * Saves what changed. It fails when it can't be saved, and the view stays. `gone` says that
   * nothing shows the file any more, so nobody can change it until it can be saved.
   */
  close?: (gone?: boolean) => Promise<unknown>
  /** Goes back to the note below it, if there is one. Tells whether that worked. */
  leave?: () => Promise<boolean>

  protected isOpen = true
  private goTo?: (place: FilePlace) => void
  private wanted?: FilePlace
  private readonly over = new AbortController()
  private readonly followers = new Set<() => void>()

  constructor(
    id: string,
    label: string,
    /** The same ones until `changed` is called. */
    readonly props: () => FileProps,
  ) {
    this.file = { id }
    const { element } = this
    element.className = 'full-view'
    element.role = 'group'
    element.ariaLabel = label
    element.tabIndex = -1
  }

  /** Takes the page, and the place for tools in its header. */
  open(put: (element: HTMLElement) => void) {
    put(this.element)
    setCurrent(this)
  }
  /** Whether it is still the one that the owner sees. */
  get isShown() {
    return current === this
  }
  /** Whether it has the keyboard from the start. Who writes in the chat beside it goes on there. */
  get takesFocus() {
    return !this.props().onFilePassage && !keyboardClosed()
  }

  /**
   * What is in it takes the focus, now that it is there or has changed. Who has it somewhere else
   * keeps it, such as in the chat, in the search or in a cell of the file.
   */
  takeFocus() {
    const { activeElement: at } = document
    if (this.takesFocus && (!at || at === document.body || at === this.element)) this.focus()
  }

  /** Goes to a place in the file, once that is there. */
  show(place: FilePlace) {
    if (this.goTo) this.goTo(place)
    else this.wanted = place
  }
  /** Says how to go to a place. Without that, a place waits. */
  shows(goTo?: (place: FilePlace) => void) {
    this.goTo = goTo
    const { wanted } = this
    if (!goTo || !wanted) return
    this.wanted = undefined
    goTo(wanted)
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

  /** Calls back when what is around the file has changed, such as the text of its note. */
  follow = (follower: () => void) => {
    this.followers.add(follower)
    return () => void this.followers.delete(follower)
  }
  changed() {
    this.followers.forEach((follower) => follower())
  }

  /** Its page is gone, so what changed is saved without it. */
  gone() {
    if (this.isOpen) void this.close?.(true).catch(() => {})
    this.isOpen = false
    this.end()
  }

  protected forget() {
    if (current === this) setCurrent()
  }

  protected end() {
    this.forget()
    this.element.remove()
    this.over.abort()
  }
}

/** A file over the page of its note. It has the keyboard meanwhile, and the note is out of reach. */
export class Cover extends FullView {
  constructor(
    override readonly note: EditorView,
    id: string,
    label: string,
  ) {
    super(id, label, () => note.state.facet(workspace)!.props())
    const { element } = this
    element.style.setProperty('--bar', appBars(note).top + 'px')
    // What is open can have an editor of its own, which must not look like the note.
    const page = note.dom.closest('.folio-editor') ?? note.dom
    this.open((element) => page.after(element))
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
    const gone = new ResizeObserver(() => note.dom.isConnected || this.gone())
    gone.observe(note.dom)
    this.signal.addEventListener('abort', () => gone.disconnect())
  }

  override get takesFocus() {
    return true
  }

  override leave = async () => {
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
}
