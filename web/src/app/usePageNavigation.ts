import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Entry } from '../api'
import type { ChatPlace } from '../chats/useOwnChat'
import type { FilePlace } from '../editor/parts/fullView'
import type { EditorRef } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { leaveFields } from '../lib/leaving'
import { keepState, readState } from '../sync/appState'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { useStableCallback } from '../ui/useStableCallback'
import {
  addressOf,
  chatAddress,
  chatIn,
  findPage,
  findPages,
  home,
  pageAddress,
  pageIn,
} from '../vault/address'
import { decodeFragment, resolve, resolveTrashed } from '../vault/links'
import { missingNotePath } from '../vault/paths'
import { label, pageTitle } from '../vault/titles'
import { useReadingPosition, type Jump } from './useReadingPosition'

/** A link that leads to no file, or to more than one. */
export interface LinkTarget {
  path: string
  anchor?: string
  // The files to choose from.
  matches: Entry[]
  // Matching files in the trash, when none are live.
  trashed?: Entry[]
}

export interface OpenOptions {
  anchor?: Jump
  // Selects the text from the anchor up to here.
  to?: number
  // Where to go in a file. Its page is in the anchor, as browsers know it too: #page=4.
  place?: Omit<FilePlace, 'page'>
  // Opens Find in the note, pre-filled with this query (empty for blank).
  find?: string
  // Puts the caret into the note. If this is false, one that is open already doesn't get it back.
  focus?: boolean
  // It was just created: the caret goes to what there is to fill in.
  created?: boolean
  // The address has this page already, so it needs no new place in the history.
  addressed?: boolean
}

const route = () => pageIn(location)
const lastPage = () => {
  const last = readState('last')
  return typeof last === 'string' ? last : ''
}
const here = () => location.pathname + location.search
const fragment = () => decodeFragment(location.hash.slice(1)) || undefined
function placeInFile(anchor?: Jump, place?: OpenOptions['place']): FilePlace | undefined {
  const value = String(anchor)
  const page = Number(/^page=(\d+)$/.exec(value)?.[1]) || undefined
  const line = Number(/^line=(\d+)$/.exec(value)?.[1]) || undefined
  const at = line ? `line ${line}` : undefined
  return page || at || place ? { ...place, page, place: place?.place ?? at } : undefined
}

// The page title and the fields inside a note save when they lose the focus,
// which the browser does not report for a field that is removed.
function leaveField() {
  const field = document.activeElement
  if (field instanceof HTMLElement && field.closest('input, textarea, .fr-cell-editor')) field.blur()
}

/** Which page or chat is open, and its address in the browser. */
export function usePageNavigation({
  vault,
  editor,
  jumpTo,
  refocus,
  onOpened,
  onChoose,
}: {
  vault: Vault
  editor: EditorRef
  jumpTo: (target: Jump, to?: number) => void
  // Gives the focus back to the note that is already open.
  refocus: () => void
  // A page or a chat took over the screen. A page can do it by leaving a chat, unless the owner
  // only went back or on in the history.
  onOpened: (leftChat?: boolean) => void
  // The owner has to say where a link leads.
  onChoose: (target: LinkTarget) => void
}) {
  // The chat on the page. No note is open then, so nothing is active.
  const [chat, setChat] = useState(() => chatIn(location))
  // Without a page in the address, the app opens the last one of any device.
  const [active, setActive] = useState(() => (chat ? '' : route() || lastPage()))
  const [failed, setFailed] = useState('')
  const [fresh, setFresh] = useState('')
  const [filePlace, setFilePlace] = useState<FilePlace>()
  const turn = useRef(0)
  const opening = useRef(false)
  const ready = useRef(false)
  const doc = vault.doc?.deleted ? null : vault.doc
  // Until its file is found, the open page is known by its address.
  const item = findPage(doc?.id ?? active, vault.entries)
  const entries = useRef(vault.entries)
  entries.current = vault.entries
  const position = useReadingPosition({ id: doc?.id, text: doc?.text, editor, jumpTo })

  // The name in the address follows the file's. When another file gets the same
  // code, only the open page can tell whose address this is.
  const showAddress = useStableCallback((opened?: string) => {
    const found = findPages(route() ?? '', entries.current)
    const entry = found.length > 1 ? found.find((e) => e.id === opened) : found[0]
    if (!entry) return
    const address = pageAddress(entry, entries.current)
    if (here() !== address) history.replaceState(history.state, '', address + location.hash)
  })
  useEffect(() => showAddress(doc?.id), [vault.entries, doc?.id, showAddress])

  // The address names this page already, so the old one can't stay under it.
  async function showUnavailable(id: string, message: string) {
    const intent = turn.current
    if (id !== (item?.id ?? active)) {
      onOpened()
      setActive(id)
      setChat(undefined)
    }
    setFailed(message)
    if (!doc) return
    try {
      await vault.open(null)
    } catch {
      if (intent !== turn.current) return
      // Its last words can't be saved. It stays, and gets its address back.
      history.replaceState(null, '', pageAddress(doc, entries.current))
      setActive(doc.id)
      setFailed('')
      notify(message)
    }
  }

  // Tells whether the page is open now. It isn't when a later call was faster.
  const open = useStableCallback(
    async (
      page: string,
      { anchor, to, place, find, focus, created, addressed }: OpenOptions = {},
    ): Promise<boolean> => {
      const intent = ++turn.current
      const found = findPages(page, entries.current)
      const id = found.length === 1 ? found[0].id : page
      const sameNote = id === doc?.id
      if (!sameNote) leaveField()
      opening.current = true
      try {
        if (found.length > 1) {
          if (addressed) await showUnavailable(id, 'This link fits more than one file.')
          if (intent === turn.current)
            onChoose({ path: page, anchor: typeof anchor === 'string' ? anchor : undefined, matches: found })
          return false
        }
        position.next.current = sameNote ? {} : { jump: anchor, to, find, focus, created }
        await vault.open(id || null)
        if (intent !== turn.current) return false
      } catch (error) {
        if (intent !== turn.current) return false
        const message = errorMessage(error)
        if (addressed) await showUnavailable(id, message)
        else notify(message)
        return false
      } finally {
        if (intent === turn.current) opening.current = false
      }
      const entry = findPage(id, entries.current)
      const url = id
        ? (entry ? pageAddress(entry, entries.current) : addressOf(id)) +
          (typeof anchor === 'string' && anchor ? '#' + encodeURIComponent(anchor) : '')
        : home
      if (!addressed && here() + location.hash !== url) history.pushState({ anchor }, '', url)
      onOpened(!!chat && !addressed)
      setFresh((created) => (created === id ? created : ''))
      setFailed('')
      keepState('last', id)
      setActive(id)
      setChat(undefined)
      setFilePlace(placeInFile(anchor, place))
      if (sameNote) {
        if (anchor !== undefined) jumpTo(anchor, to)
        if (find !== undefined) editor.current?.find(find)
        else if (anchor === undefined && focus !== false) refocus()
      }
      return true
    },
  )

  // A file that the note or its chat leads to shows over the note, so both stay where they are.
  // Tells whether it can.
  function openOver(page: string, anchor?: string, words?: string) {
    const entry = doc && findPage(page, vault.entries)
    return !!entry && !!editor.current?.openFile(entry.id, placeInFile(anchor, { words }))
  }

  // Gives a chat the whole page. Tells whether it is there now. `instead` of another one, it is no
  // step in the history.
  async function openChat(next: ChatPlace, { addressed = false, instead = false } = {}) {
    const intent = ++turn.current
    if (next.id !== chat?.id) leaveField()
    opening.current = true
    try {
      // Also when the chat is there already: a note can be on its way.
      await vault.open(null)
      if (intent !== turn.current) return false
    } catch (error) {
      // The last words of the note can't be saved, so it stays.
      if (intent !== turn.current) return false
      if (addressed && doc) history.replaceState(null, '', pageAddress(doc, entries.current))
      notify(errorMessage(error))
      return false
    } finally {
      if (intent === turn.current) opening.current = false
    }
    const address = chatAddress(next)
    if (!addressed && here() !== address) history[instead ? 'replaceState' : 'pushState'](null, '', address)
    setChat(next)
    setActive('')
    setFailed('')
    onOpened()
    return true
  }

  const openAddress = useEffectEvent(() => {
    if (vault.loading || opening.current) return
    if (chat) {
      ready.current = true
      return
    }
    if (ready.current) {
      // A deep link may be missing from the cached catalog, or become live
      // again after a restore. Retry on availability changes, never on every render.
      if (!doc && item?.kind === 'note' && !item.deleted)
        void open(item.id, { anchor: fragment() || history.state?.anchor, addressed: true })
      return
    }
    ready.current = true
    // Only an address asks for a page that is gone. The page of the last visit gives way
    // to the first note when it is gone or in the trash by now.
    const last = findPage(active, vault.entries)
    const start =
      route() || (last && !last.deleted)
        ? active
        : (vault.entries.find((e) => e.kind === 'note' && !e.deleted)?.id ?? '')
    if (start !== active) setActive(start)
    if (!start) return
    const anchor = fragment()
    if (!route()) {
      history.replaceState(null, '', addressOf(start))
      showAddress()
    }
    void open(start, { anchor, addressed: true })
  })
  useEffect(
    () => openAddress(),
    [
      vault.loading,
      vault.online,
      vault.expired,
      active,
      doc?.id,
      item?.id,
      item?.kind,
      item?.deleted,
      item?.revision,
    ],
  )

  const goBack = useEffectEvent((state?: { anchor?: Jump } | null) => {
    const next = chatIn(location)
    if (next) return void openChat(next, { addressed: true })
    showAddress()
    void open(route() || '', { anchor: fragment() || state?.anchor, addressed: true })
  })
  // A click on a notification: public/notifications.js.
  const goTo = useEffectEvent((address: string) => {
    if (here() + location.hash !== address) history.pushState(null, '', address)
    goBack()
  })
  useEffect(() => {
    const events = new AbortController()
    const { signal } = events
    window.addEventListener(
      'popstate',
      ({ state }) => {
        leaveFields()
        goBack(state)
      },
      { signal },
    )
    navigator.serviceWorker?.addEventListener(
      'message',
      ({ data }: MessageEvent<{ open?: string } | undefined>) => data?.open && goTo(data.open),
      { signal },
    )
    return () => events.abort()
  }, [])

  type Follow = (target: string, wiki: boolean, source?: string, words?: string) => void
  const following =
    (show: (id: string, anchor: string, words?: string) => void): Follow =>
    (target, wiki, source = doc?.path ?? '', words) => {
      if (/^(https?:|mailto:)/i.test(target)) {
        window.open(target, '_blank', 'noopener,noreferrer')
        return
      }
      const at = target.indexOf('#')
      const hash = at < 0 ? '' : target.slice(at + 1)
      try {
        const anchor = hash && decodeFragment(hash),
          matches = resolve(target, wiki, source, vault.entries)
        if (matches.length === 1) {
          show(matches[0].id, anchor, words)
          return
        }
        const trashed = matches.length ? [] : resolveTrashed(target, wiki, source, vault.entries)
        const path = missingNotePath(target, wiki, source)
        if (!path) return notify('Invalid link target')
        onChoose(trashed.length ? { path, anchor, matches, trashed } : { path, anchor, matches })
      } catch {
        notify('Invalid link target')
      }
    }

  return {
    doc,
    // The file of the open page, also when it is not a note or in the trash.
    item,
    // The ID or address of the open page.
    active,
    // The chat that has the page to itself.
    chat,
    openChat,
    // Why it can't be shown.
    failed,
    // Whether the open note was just created here.
    fresh: !!doc && fresh === doc.id,
    // Where to go in the open file, as asked with it.
    filePlace,
    open,
    openOver,
    // A note without a name starts with its title, and one that has a name with its text.
    openCreated: (entry: Entry) => {
      const named = !!pageTitle(label(entry))
      if (!named) setFresh(entry.id)
      void open(entry.id, { focus: named, created: true })
    },
    following,
    // Follows a link of a note, or of the open one.
    follow: following((id, anchor) => void open(id, { anchor })),
    // The same from the open note itself, which stays below a file.
    followOver: following((id, anchor, words) => {
      if (!openOver(id, anchor, words)) void open(id, { anchor })
    }),
    onScroll: position.onScroll,
  }
}

export type PageNavigation = ReturnType<typeof usePageNavigation>
