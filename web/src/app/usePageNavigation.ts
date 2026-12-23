import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Entry } from '../api'
import type { EditorRef } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { readStored, store } from '../lib/storage'
import type { Vault } from '../sync/types'
import { notify } from '../ui/Toasts'
import { useStableCallback } from '../ui/useStableCallback'
import { findPage, findPages, pageAddress } from '../vault/address'
import { decodeFragment, resolve } from '../vault/links'
import { missingNotePath } from '../vault/paths'
import { useReadingPosition, type Jump } from './useReadingPosition'

/** A link that leads to no file, or to more than one. */
export interface LinkTarget {
  path: string
  anchor?: string
  // The files to choose from.
  matches: Entry[]
}

export interface OpenOptions {
  anchor?: Jump
  // Selects the text from the anchor up to here.
  to?: number
  // Puts the caret into the note.
  focus?: boolean
  // The address has this page already, so it needs no new place in the history.
  addressed?: boolean
}

const route = () => /^\/n\/([\w-]+)/.exec(location.pathname)?.[1]
const fragment = () => decodeFragment(location.hash.slice(1)) || undefined

/** Which page is open, and its address in the browser. */
export function usePageNavigation({
  vault,
  storageKey,
  editor,
  jumpTo,
  refocus,
  onOpened,
  onChoose,
}: {
  vault: Vault
  storageKey: string
  editor: EditorRef
  jumpTo: (target: Jump, to?: number) => void
  // Gives the focus back to the note that is already open.
  refocus: () => void
  // A page took over the screen.
  onOpened: () => void
  // The owner has to say where a link leads.
  onChoose: (target: LinkTarget) => void
}) {
  const [active, setActive] = useState(() => route() || (readStored(storageKey + 'last') ?? ''))
  const [failed, setFailed] = useState('')
  const [fresh, setFresh] = useState('')
  const turn = useRef(0)
  const opening = useRef(false)
  const ready = useRef(false)
  const doc = vault.doc?.deleted ? null : vault.doc
  // Until its file is found, the open page is known by its address.
  const item = findPage(doc?.id ?? active, vault.entries)
  const entries = useRef(vault.entries)
  entries.current = vault.entries
  const position = useReadingPosition({ id: doc?.id, storageKey, editor, jumpTo })

  // The name in the address follows the file's. When another file gets the same
  // code, only the open page can tell whose address this is.
  const showAddress = useStableCallback((opened?: string) => {
    const found = findPages(route() ?? '', entries.current)
    const entry = found.length > 1 ? found.find((e) => e.id === opened) : found[0]
    if (!entry) return
    const address = pageAddress(entry, entries.current)
    if (location.pathname !== address) history.replaceState(history.state, '', address + location.hash)
  })
  useEffect(() => showAddress(doc?.id), [vault.entries, doc?.id, showAddress])

  const open = useStableCallback(
    async (page: string, { anchor, to, focus, addressed }: OpenOptions = {}): Promise<void> => {
      const intent = ++turn.current
      const found = findPages(page, entries.current)
      if (found.length > 1) {
        opening.current = false
        setFailed('This link fits more than one file.')
        onChoose({ path: page, anchor: typeof anchor === 'string' ? anchor : undefined, matches: found })
        return
      }
      const id = found[0]?.id ?? page
      const sameNote = id === doc?.id
      position.next.current = sameNote ? {} : { jump: anchor, to, focus }
      opening.current = true
      try {
        await vault.open(id || null)
      } catch (error) {
        if (intent !== turn.current) return
        const message = errorMessage(error)
        if (doc) notify(message)
        else setFailed(message)
        return
      } finally {
        if (intent === turn.current) opening.current = false
      }
      if (intent !== turn.current) return
      const entry = findPage(id, entries.current)
      const url = id
        ? (entry ? pageAddress(entry, entries.current) : `/n/${id}`) +
          (typeof anchor === 'string' && anchor ? '#' + encodeURIComponent(anchor) : '')
        : '/'
      if (!addressed && location.pathname + location.hash !== url) history.pushState({ anchor }, '', url)
      onOpened()
      setFresh((created) => (created === id ? created : ''))
      setFailed('')
      store(storageKey + 'last', id)
      setActive(id)
      if (sameNote) {
        if (anchor !== undefined) jumpTo(anchor, to)
        else refocus()
      }
    },
  )

  const openAddress = useEffectEvent(() => {
    if (vault.loading || opening.current) return
    if (ready.current) {
      // A deep link may be missing from the cached catalog, or become live
      // again after a restore. Retry on availability changes, never on every render.
      if (!doc && item?.kind === 'note' && !item.deleted)
        void open(item.id, { anchor: fragment() || history.state?.anchor, addressed: true })
      return
    }
    ready.current = true
    const start = active || vault.entries.find((e) => e.kind === 'note' && !e.deleted)?.id
    if (!start) return
    const anchor = fragment()
    if (!route()) {
      history.replaceState(null, '', `/n/${start}`)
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

  const goBack = useEffectEvent((event: PopStateEvent) => {
    // The page title and the fields inside a note save when they lose the focus,
    // which the browser does not report for a field that is removed.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    showAddress()
    void open(route() || '', { anchor: fragment() || event.state?.anchor, addressed: true })
  })
  useEffect(() => {
    window.addEventListener('popstate', goBack)
    return () => window.removeEventListener('popstate', goBack)
  }, [])

  function follow(target: string, wiki: boolean, source = doc?.path ?? '') {
    if (/^(https?:|mailto:)/i.test(target)) {
      window.open(target, '_blank', 'noopener,noreferrer')
      return
    }
    const [, hash] = target.split('#', 2)
    try {
      const anchor = hash && decodeFragment(hash),
        matches = resolve(target, wiki, source, vault.entries)
      if (matches.length === 1) {
        void open(matches[0].id, { anchor })
        return
      }
      const path = missingNotePath(target, wiki, source)
      if (!path) return notify('Invalid link target')
      onChoose({ path, anchor, matches })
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
    // Why it can't be shown.
    failed,
    // Whether the open note was just created here.
    fresh: !!doc && fresh === doc.id,
    open,
    openCreated: (entry: Entry) => {
      setFresh(entry.id)
      void open(entry.id)
    },
    // Follows a link of a note, or of the open one.
    follow,
    onScroll: position.onScroll,
  }
}
