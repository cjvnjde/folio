import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { KeyboardEvent } from 'react'
import { LoaderCircle, Search, X } from 'lucide-react'
import { getChats, type ChatInfo, type Entry, type Hit, type Tag } from '../api'
import { errorMessage } from '../lib/errors'
import { matchTags } from '../markdown/tags'
import type { Vault } from '../sync/types'
import { WordSearch } from '../sync/wordSearch'
import { forInputMethod } from '../ui/inputMethod'
import { Modal } from '../ui/Modal'
import { searchedPath } from '../vault/fileTypes'
import { hiddenLast } from '../vault/hidden'
import { basename } from '../vault/paths'
import { validatePath } from '../vault/validation'
import { FinderRow } from './FinderRow'
import { wordPattern } from '../ui/Marked'
import { filename, pathError, presentation, type Tree } from './tree'
import type { NavigationProps } from './types'

interface Matches {
  /** What was searched for. */
  query?: string
  hits: Hit[]
  chats?: ChatInfo[]
  partial: boolean
  error?: string
}
// A note or folder found by name, a place in a note, a chat, a tag to search in, or
// the name for a new note.
export type Result = Entry | Hit | ChatInfo | Tag | { create: string }
const key = (item: Result) =>
  'create' in item ? '+' : 'notes' in item ? '#' + item.name : 'title' in item ? 'chat:' + item.id : item.id

// Notes and folders with all words in their name, as in a text: those as they were
// typed come first, and those with typos are apart. Then the shortest is the closest.
function byName(files: Entry[], query: string) {
  const words = new WordSearch(query)
  const named = files.flatMap((entry) => {
    const { title } = presentation(entry)
    const match = words.match(title, '')
    return match ? [{ entry, rank: match.rank, length: title.length }] : []
  })
  named.sort((a, b) => a.rank - b.rank || a.length - b.length)
  const typos = named.findIndex(({ rank }) => rank > 1)
  const entries = named.map(({ entry }) => entry)
  return typos < 0 ? [entries, []] : [entries.slice(0, typos), entries.slice(typos)]
}

const hasText = ({ kind, path }: Entry) => kind === 'note' || (kind === 'asset' && searchedPath.test(path))

interface Arranged {
  items: Result[]
  /** Index where the secondary group (Chats or Notes) begins, or -1 if absent. */
  secondaryStart: number
  secondaryLabel?: string
}

// What was found in the text of these files goes with the names. A name with typos is a better
// guess than a text with typos, but not than one without. Results from the active sidebar tab
// come first, with the other kind below a quiet divider.
function arrange(
  [exact, loose]: Entry[][],
  found: Matches,
  files: Entry[],
  query: string,
  hidden: (item: Pick<Entry, 'id'>) => boolean,
  chatsFirst: boolean,
): Arranged {
  const searchable = new Set(files.flatMap((entry) => (hasText(entry) ? [entry.id] : [])))
  const hits = found.hits.filter(({ id }) => searchable.has(id))
  const [first] = hits
  // A chat is also found by the name of its note, which is no better than by its messages.
  const words = new WordSearch(query)
  const named = (chat: ChatInfo) => !!words.match(chat.title, '')
  const match = first && words.match(basename(first.path), first.excerpt)
  const close = !!match && match.rank < 2
  const seenNotes = new Set<string>()
  const noteMatches = hiddenLast(
    [...exact, ...(close ? hits : []), ...loose, ...(close ? [] : hits)].filter(
      ({ id }) => !seenNotes.has(id) && seenNotes.add(id),
    ),
    hidden,
  )
  const seenChats = new Set<string>()
  const rawChats = found.chats ?? []
  const chatMatches = [...rawChats.filter(named), ...rawChats.filter((chat) => !named(chat))].filter(
    ({ id }) => !seenChats.has(id) && seenChats.add(id),
  )
  if (chatsFirst) {
    return {
      items: [...chatMatches, ...noteMatches],
      secondaryStart: noteMatches.length ? chatMatches.length : -1,
      secondaryLabel: noteMatches.length ? 'Notes' : undefined,
    }
  }
  return {
    items: [...noteMatches, ...chatMatches],
    secondaryStart: chatMatches.length ? noteMatches.length : -1,
    secondaryLabel: chatMatches.length ? 'Chats' : undefined,
  }
}

function available(name: string, tree: Tree, entries: Entry[]) {
  const path = filename(name, 'note')
  if (pathError(tree, '', path)) return false
  try {
    validatePath(entries, path, 'note')
    return true
  } catch {
    return false
  }
}

/** Finds notes, documents, folders and chats by name and text, and notes by tag. */
export function Finder({
  tree,
  vault,
  aiEnabled = true,
  recent,
  priority = 'files',
  activeChat,
  tag: initial,
  query: initialQuery,
  close,
  onOpen,
  onFolder,
  onChat,
  onCreate,
}: {
  tree: Tree
  vault: Vault
  aiEnabled?: boolean
  // What to show before anything is typed.
  recent: Entry[]
  /** Which sidebar tab opened the search: puts that kind first. */
  priority?: 'files' | 'chats'
  /** The chat currently open, omitted from initial recent chats like the open note. */
  activeChat?: string
  // Searches in the notes with this tag.
  tag?: string
  // Pre-fills the search box.
  query?: string
  close: () => void
  onOpen: NavigationProps['onOpen']
  onFolder: (path: string) => void
  /** Opens a chat. Without it, there are none to look for. */
  onChat?: (chat: ChatInfo) => void
  onCreate: (name: string) => void
}) {
  const [text, setText] = useState(initialQuery ?? '')
  // The mouse is over a row already, which must not move away from under it.
  const [cursor, setCursor] = useState({ at: 0, scroll: true })
  const [limit, setLimit] = useState(50)
  const [found, setFound] = useState<Matches>()
  const [relatedWanted, setRelatedWanted] = useState<{ query: string; immediate: boolean }>()
  const [semantic, setSemantic] = useState<{ query: string; hits: Hit[] }>()
  const [semanticLoading, setSemanticLoading] = useState(false)
  // The tag to search in, and the notes that have it.
  const [tag, setTag] = useState(initial)
  const [tagged, setTagged] = useState<Matches>()
  const [tags, setTags] = useState<Awaited<ReturnType<Vault['tags']>> & { error?: string }>()
  const [recentChats, setRecentChats] = useState<{ chats: ChatInfo[]; error?: string }>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const relatedHeading = useRef<HTMLDivElement>(null)
  // The height of the list before the words that are searched for now. It keeps that until the
  // answer is there: it would shrink to the names that are found at once, and grow again.
  const height = useRef(0)
  const listId = useId()
  // A "#" lists the tags. What isn't one is ordinary text to look for.
  const typed = tag ? null : /^#(\S*)$/.exec(text.trim())?.[1]
  const listed = useMemo(() => (typed == null || !tags ? [] : matchTags(tags.tags, typed)), [typed, tags])
  const listing = typed != null && (!typed || !tags || listed.length > 0)
  const query = listing ? '' : text.trim()
  const preferChats = priority === 'chats' && !!onChat && !tag
  const chatsOnline = preferChats && vault.online
  const chatsOffline = preferChats && !vault.online
  const latestChats = useMemo(
    () => (recentChats?.chats ?? []).filter((chat) => chat.id !== activeChat),
    [recentChats, activeChat],
  )
  const files = useMemo(() => {
    const folders = new Set(tree.folders)
    const all = [...tree.byId.values()].filter(
      (entry) => folders.has(entry) || (hasText(entry) && (!tag || entry.kind === 'note')),
    )
    if (!tag) return all
    const ids = new Set(tagged?.hits.map((hit) => hit.id))
    return all.filter((entry) => ids.has(entry.id))
  }, [tree, tag, tagged])
  const hidden = useCallback(({ id }: Pick<Entry, 'id'>) => !!tree.hidden.get(id)?.owner, [tree])
  const named = useMemo(
    () => byName(files, query).map((entries) => hiddenLast(entries, hidden)),
    [files, query, hidden],
  )
  const arranged = useMemo((): Arranged => {
    if (listing) return { items: listed, secondaryStart: -1 }
    if (!query && tagged)
      return {
        items: hiddenLast(
          tagged.hits.filter((hit) => tree.byId.has(hit.id)),
          hidden,
        ),
        secondaryStart: -1,
      }
    if (!query) {
      if (chatsOnline) return { items: latestChats, secondaryStart: -1 }
      const notes = hiddenLast(recent, hidden)
      return {
        items: notes,
        secondaryStart: chatsOffline && notes.length ? 0 : -1,
        secondaryLabel: chatsOffline && notes.length ? 'Notes' : undefined,
      }
    }
    // Wait for server chats before showing note-only title matches when Chats have priority.
    if (!found) return { items: chatsOnline ? [] : named[0], secondaryStart: -1 }
    return arrange(named, found, files, query, hidden, preferChats)
  }, [
    listing,
    listed,
    query,
    tagged,
    tree,
    chatsOnline,
    chatsOffline,
    latestChats,
    recent,
    found,
    named,
    files,
    hidden,
    preferChats,
  ])
  const matches = arranged.items
  const semanticEnabled =
    aiEnabled && !tag && !listing && vault.online && !!vault.ai?.search?.semanticModel && query.length >= 3
  // Like the matches, these stay until the answer for the words that are typed now.
  const related = useMemo((): Hit[] => {
    if (!semanticEnabled || !semantic) return []
    const shownIds = new Set(matches.map(key))
    const searchable = new Set(files.flatMap((entry) => (hasText(entry) ? [entry.id] : [])))
    const seen = new Set<string>()
    const fresh = semantic.hits.filter(
      (hit) => searchable.has(hit.id) && !shownIds.has(hit.id) && !seen.has(hit.id) && seen.add(hit.id),
    )
    return hiddenLast(fresh, hidden)
  }, [semanticEnabled, semantic, matches, files, hidden])
  const searched = !!query && !!found && !found.error
  const creatable = useMemo(
    () => searched && !tag && !matches.length && available(query, tree, vault.entries),
    [searched, tag, matches, query, tree, vault.entries],
  )
  const combined = useMemo((): Result[] => {
    const primary: Result[] = creatable ? [{ create: query }] : matches
    return related.length ? [...primary, ...related] : primary
  }, [creatable, query, matches, related])
  const relatedStart = creatable ? 1 : matches.length
  const headings = useMemo(() => {
    const map = new Map<number, string>()
    if (!creatable && arranged.secondaryStart >= 0 && arranged.secondaryLabel)
      map.set(arranged.secondaryStart, arranged.secondaryLabel)
    if (related.length) map.set(relatedStart, 'Related')
    return map
  }, [creatable, arranged.secondaryStart, arranged.secondaryLabel, related.length, relatedStart])
  const semanticPending =
    semanticEnabled && searched && !matches.length && !creatable && semantic?.query !== query
  // While someone types, what was found for the words before stays until the answer for
  // these is there. A list that empties and fills with each letter is hard to look at.
  const searching = !!query && found?.query !== query
  const loadingRecentChats = chatsOnline && !query && !listing && !recentChats
  // The list stays as it is until there is something else to show.
  const loading = listing
    ? !tags
    : (!!tag && !tagged) || loadingRecentChats || (searching && !combined.length && !creatable)
  // With a tag or initial chats, the recent notes were never there.
  const waitsInitialChats = priority === 'chats' && !!onChat && !initial && vault.online
  const last = useRef<{ results: Result[]; headings: Map<number, string> }>(
    initial || waitsInitialChats ? { results: [], headings: new Map() } : { results: combined, headings },
  )
  const shownState: { results: Result[]; headings: Map<number, string> } = loading
    ? last.current
    : { results: combined, headings }
  const { results, headings: shownHeadings } = shownState
  useLayoutEffect(() => void (last.current = shownState))
  const current = Math.min(cursor.at, results.length - 1)
  const shown = Math.max(limit, current + 1)
  const visible = shown >= results.length ? results : results.slice(0, shown)
  const pattern = useMemo(() => (query ? wordPattern(query) : undefined), [query])
  const search = useEffectEvent(async (q: string, signal: AbortSignal): Promise<Matches> => {
    // Only the server has the chats. Notes are there without it too.
    const chats = onChat && vault.online && !tag ? getChats({ search: q, limit: 50 }, signal) : undefined
    const [notes, talks] = await Promise.all([vault.search(q, '', signal), chats?.catch(() => undefined)])
    return { ...notes, chats: talks?.chats }
  })
  const openPending = useRef(false)
  const openFirst = useEffectEvent((result: Matches) => {
    const [first] = arrange(named, result, files, query, hidden, preferChats).items
    if (first) open(first)
    else if (creatable) open({ create: query })
  })
  useEffect(() => {
    if (!query) {
      setFound(undefined)
      setRelatedWanted(undefined)
      setSemantic(undefined)
      setSemanticLoading(false)
      return
    }
    const controller = new AbortController()
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await search(query, controller.signal)
        if (cancelled) return
        setFound({ ...result, query })
        if (openPending.current) {
          openPending.current = false
          openFirst(result)
        }
      } catch (reason) {
        if (cancelled) return
        openPending.current = false
        setFound({ query, hits: [], partial: false, error: errorMessage(reason) })
      }
    }, 160)
    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [query, vault.online])
  // Trigger lazy "Related" semantic search automatically once lexical results finish if
  // there are no lexical matches or they don't fill the scroll container (so Related is in view).
  useLayoutEffect(() => {
    if (!semanticEnabled || found?.query !== query || relatedWanted?.query === query) return
    const el = list.current
    const fills = () => {
      if (!el || !matches.length) return false
      // What is there for the words before is still below the matches.
      const end = relatedHeading.current?.getBoundingClientRect().top
      const height = end == null ? el.scrollHeight : end - el.getBoundingClientRect().top + el.scrollTop
      return shown < matches.length || height > el.clientHeight + 24
    }
    if (found.error || fills()) setSemantic(undefined)
    else setRelatedWanted({ query, immediate: false })
  }, [semanticEnabled, found, query, relatedWanted, matches.length, shown])
  // Frontend-debounced lazy semantic search: only runs once relatedWanted matches query.
  const searchRelated = useEffectEvent((q: string, signal: AbortSignal) =>
    vault.searchSemantic ? vault.searchSemantic(q, '', signal) : Promise.resolve([]),
  )
  useEffect(() => {
    if (!semanticEnabled) setSemantic(undefined)
    setSemanticLoading(false)
    if (!semanticEnabled || relatedWanted?.query !== query) return
    const controller = new AbortController()
    let cancelled = false
    const run = async () => {
      setSemanticLoading(true)
      try {
        const hits = await searchRelated(query, controller.signal)
        if (cancelled) return
        setSemantic({ query, hits })
      } catch {
        if (cancelled) return
        setSemantic({ query, hits: [] })
      } finally {
        if (!cancelled) setSemanticLoading(false)
      }
    }
    // Explicit scroll-to-bottom fetches immediately; auto-trigger after typing waits an
    // extra 240 ms (400 ms total after the last keystroke) so partial words aren't embedded.
    const timer = relatedWanted.immediate ? undefined : setTimeout(() => void run(), 240)
    if (relatedWanted.immediate) void run()
    return () => {
      cancelled = true
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [semanticEnabled, relatedWanted, query])
  useEffect(() => {
    if (!chatsOnline) return
    const controller = new AbortController()
    getChats({ limit: 50 }, controller.signal).then(
      ({ chats }) => {
        if (!controller.signal.aborted) setRecentChats({ chats })
      },
      (reason) => {
        if (!controller.signal.aborted) setRecentChats({ chats: [], error: errorMessage(reason) })
      },
    )
    return () => controller.abort()
  }, [chatsOnline])
  const { tagged: notesWith, tags: allTags } = vault
  useEffect(() => {
    if (!tag) return
    const controller = new AbortController()
    notesWith(tag, controller.signal).then(setTagged, (reason) => {
      if (!controller.signal.aborted) setTagged({ hits: [], partial: false, error: errorMessage(reason) })
    })
    return () => controller.abort()
  }, [tag, vault.online, notesWith])
  const tagging = typed != null
  useEffect(() => {
    if (!tagging) return
    const controller = new AbortController()
    allTags(controller.signal).then(setTags, (reason) => {
      if (!controller.signal.aborted) setTags({ tags: [], partial: false, error: errorMessage(reason) })
    })
    return () => controller.abort()
  }, [tagging, vault.online, allTags])
  useLayoutEffect(() => {
    if (cursor.scroll)
      list.current?.querySelectorAll('[role="option"]')[current]?.scrollIntoView({ block: 'nearest' })
  }, [cursor, current, query, found, related.length])

  function type(value: string) {
    openPending.current = false
    if (!searching) height.current = list.current!.offsetHeight
    setText(value)
    setCursor({ at: 0, scroll: true })
    setLimit(50)
  }
  function choose(name?: string) {
    type('')
    setTag(name)
    setTagged(undefined)
    input.current?.focus()
  }
  function open(item: Result) {
    if ('notes' in item) return choose(item.name)
    close()
    if ('create' in item) onCreate(item.create)
    // Approximate hits provide a useful jump position, not an exact selection.
    else if ('title' in item) onChat?.(item)
    else if ('page' in item && item.page) onOpen(item.id, `page=${item.page}`, true, query)
    else if ('from' in item) onOpen(item.id, item.from)
    else if (item.kind === 'folder') onFolder(item.path)
    else onOpen(item.id)
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (forInputMethod(event)) return
    if (event.key === 'Backspace' && tag && !text && !event.repeat) {
      event.preventDefault()
      choose()
      return
    }
    // The first row can still change, unless its name has the words and notes have priority.
    const certain = !chatsOnline && !!named[0][0] && results[0] === named[0][0]
    const unsure = !results.length || loading || (!cursor.at && !certain)
    if (event.key === 'Enter' && searching && unsure) {
      event.preventDefault()
      openPending.current = true
      return
    }
    if (loading || !results.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor({ at: (current + step + results.length) % results.length, scroll: true })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(results[current])
    }
  }
  const source = listing ? tags : query ? found : tagged
  const error =
    (listing && tags?.error) ||
    found?.error ||
    (tag && tagged?.error) ||
    (!query && !listing && chatsOnline ? recentChats?.error : undefined)
  const places = onChat ? (preferChats ? 'chats and notes' : 'notes and chats') : 'notes'
  const waits = (!!initial && !tagged) || (waitsInitialChats && !recentChats)
  const empty = listing
    ? 'No tags yet'
    : query || tag
      ? 'No matches'
      : chatsOnline
        ? recentChats?.chats.length
          ? 'No other chats yet'
          : 'No chats yet'
        : 'No other notes yet'
  return (
    <Modal title="Search" close={close} size="list" waits={waits}>
      <div className="field fn-query">
        <Search size={17} />
        {tag && (
          <button
            type="button"
            className="folio-tag fn-tag"
            aria-label={`Remove tag ${tag}`}
            onClick={() => choose()}
          >
            <span>#{tag}</span>
            <X size={13} />
          </button>
        )}
        <input
          data-focus
          ref={input}
          aria-label={tag ? `Search notes with the tag ${tag}` : `Search ${places}, or # for tags`}
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-activedescendant={current < 0 ? undefined : `${listId}-${current}`}
          placeholder={tag ? 'Search in these notes…' : `Search ${places}, or # for tags…`}
          value={text}
          onKeyDown={navigate}
          onChange={(event) => type(event.target.value)}
        />
        {(searching || loading) && (
          // Each letter starts its delay again, so only an answer that is slow shows it.
          <span className="fn-slow" key={text}>
            <LoaderCircle size={15} className="spinner" />
          </span>
        )}
      </div>
      {source?.partial ? (
        <p role="status">Only cached notes were searched.</p>
      ) : (
        chatsOffline && !listing && <p role="status">Chats need a connection.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div
        className="fn-results"
        role="listbox"
        aria-label="Results"
        aria-busy={searching || loading}
        id={listId}
        ref={list}
        style={searching ? { minHeight: height.current } : undefined}
        onScroll={(event) => {
          const el = event.currentTarget
          if (shown < results.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 200)
            setLimit(shown + 50)
          if (
            semanticEnabled &&
            found?.query === query &&
            !found.error &&
            relatedWanted?.query !== query &&
            shown >= results.length &&
            el.scrollTop + el.clientHeight >= el.scrollHeight - 120
          ) {
            setRelatedWanted({ query, immediate: true })
          }
        }}
      >
        {visible.map((item, index) => {
          const heading = shownHeadings.get(index)
          return (
            <Fragment key={key(item)}>
              {heading && (
                <div
                  className="fn-section"
                  role="presentation"
                  ref={index === relatedStart && related.length ? relatedHeading : undefined}
                >
                  {heading}
                </div>
              )}
              <FinderRow
                id={`${listId}-${index}`}
                item={item}
                index={index}
                count={results.length}
                current={index === current}
                pattern={pattern}
                tree={tree}
                vault={vault}
                onPoint={() => index !== current && setCursor({ at: index, scroll: false })}
                onClick={() => open(item)}
              />
            </Fragment>
          )
        })}
        {semanticLoading && !related.length && relatedWanted?.query === query && (
          <div className="fn-section fn-section-loading" role="status">
            <LoaderCircle size={13} className="spinner" />
            <span>Finding related…</span>
          </div>
        )}
      </div>
      {!results.length && !loading && !semanticPending && !error && !(chatsOffline && !query && !listing) && (
        <p className="fn-empty" role="status">
          {empty}
        </p>
      )}
    </Modal>
  )
}
