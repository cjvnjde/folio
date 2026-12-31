import {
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
import { hiddenLast } from '../vault/hidden'
import { basename } from '../vault/paths'
import { validatePath } from '../vault/validation'
import { FinderRow } from './FinderRow'
import { wordPattern } from './Marked'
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
const key = (item: Result) => ('create' in item ? '+' : 'notes' in item ? '#' + item.name : item.id)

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

const isPdf = (entry: Entry) => entry.kind === 'asset' && entry.path.toLowerCase().endsWith('.pdf')

// What was found in the notes and indexed PDFs among these files goes with the names. A name
// with typos is a better guess than a text with typos, but not than one without. Chats come
// after the notes that were found in the same way.
function arrange(
  [exact, loose]: Entry[][],
  found: Matches,
  files: Entry[],
  query: string,
  hidden: (item: Pick<Entry, 'id'>) => boolean,
) {
  const searchable = new Set(
    files.flatMap((entry) => (entry.kind === 'note' || isPdf(entry) ? [entry.id] : [])),
  )
  const hits = found.hits.filter(({ id }) => searchable.has(id))
  const [first] = hits
  // A chat is also found by the name of its note, which is no better than by its messages.
  const words = new WordSearch(query)
  const named = (chat: ChatInfo) => !!words.match(chat.title, '')
  const match = first && words.match(basename(first.path), first.excerpt)
  const close = !!match && match.rank < 2
  const chats = found.chats ?? []
  const all = [
    ...exact,
    ...chats.filter(named),
    ...(close ? hits : []),
    ...chats.filter((chat) => !named(chat)),
    ...loose,
    ...(close ? [] : hits),
  ]
  const seen = new Set<string>()
  return hiddenLast(
    all.filter(({ id }) => !seen.has(id) && seen.add(id)),
    hidden,
  )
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

/** Finds notes, folders and chats by name and text, and notes by tag. */
export function Finder({
  tree,
  vault,
  recent,
  tag: initial,
  close,
  onOpen,
  onFolder,
  onChat,
  onCreate,
}: {
  tree: Tree
  vault: Vault
  // What to show before anything is typed.
  recent: Entry[]
  // Searches in the notes with this tag.
  tag?: string
  close: () => void
  onOpen: NavigationProps['onOpen']
  onFolder: (path: string) => void
  /** Opens a chat. Without it, there are none to look for. */
  onChat?: (chat: ChatInfo) => void
  onCreate: (name: string) => void
}) {
  const [text, setText] = useState('')
  // The mouse is over a row already, which must not move away from under it.
  const [cursor, setCursor] = useState({ at: 0, scroll: true })
  const [limit, setLimit] = useState(50)
  const [found, setFound] = useState<Matches>()
  // The tag to search in, and the notes that have it.
  const [tag, setTag] = useState(initial)
  const [tagged, setTagged] = useState<Matches>()
  const [tags, setTags] = useState<Awaited<ReturnType<Vault['tags']>> & { error?: string }>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // The height of the list before the words that are searched for now. It keeps that until the
  // answer is there: it would shrink to the names that are found at once, and grow again.
  const height = useRef(0)
  const listId = useId()
  // A "#" lists the tags. What isn't one is ordinary text to look for.
  const typed = tag ? null : /^#(\S*)$/.exec(text.trim())?.[1]
  const listed = useMemo(() => (typed == null || !tags ? [] : matchTags(tags.tags, typed)), [typed, tags])
  const listing = typed != null && (!typed || !tags || listed.length > 0)
  const query = listing ? '' : text.trim()
  const files = useMemo(() => {
    const folders = new Set(tree.folders)
    const all = [...tree.byId.values()].filter(
      (entry) => entry.kind === 'note' || folders.has(entry) || (!tag && isPdf(entry)),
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
  const matches = useMemo((): Result[] => {
    if (listing) return listed
    if (!query && tagged)
      return hiddenLast(
        tagged.hits.filter((hit) => tree.byId.has(hit.id)),
        hidden,
      )
    if (!query) return hiddenLast(recent, hidden)
    if (!found) return named[0]
    return arrange(named, found, files, query, hidden)
  }, [listing, listed, query, tagged, tree, named, files, recent, found, hidden])
  const searched = !!query && !!found && !found.error
  const creatable = useMemo(
    () => searched && !tag && !matches.length && available(query, tree, vault.entries),
    [searched, tag, matches, query, tree, vault.entries],
  )
  // While someone types, what was found for the words before stays until the answer for
  // these is there. A list that empties and fills with each letter is hard to look at.
  const searching = !!query && found?.query !== query
  // The list stays as it is until there is something else to show.
  const loading = listing ? !tags : (!!tag && !tagged) || (searching && !matches.length && !creatable)
  // With a tag, the recent notes were never there.
  const last = useRef(initial ? [] : matches)
  const results = loading ? last.current : creatable ? [{ create: query }] : matches
  useLayoutEffect(() => void (last.current = results))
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
    const [first] = arrange(named, result, files, query, hidden)
    if (first) open(first)
    else if (creatable) open({ create: query })
  })
  useEffect(() => {
    if (!query) return setFound(undefined)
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
    if (cursor.scroll) list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [cursor, current, query, found])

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
    else if ('page' in item && item.page) onOpen(item.id, `page=${item.page}`)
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
    // The first row can still change, unless its name has the words.
    const unsure = !results.length || loading || (!cursor.at && results[0] !== named[0][0])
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
  const error = (listing && tags?.error) || found?.error || (tag && tagged?.error)
  const places = onChat ? 'notes and chats' : 'notes'
  return (
    <Modal title="Search" close={close} size="list" waits={!!initial && !tagged}>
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
      {source?.partial && <p role="status">Only cached notes were searched.</p>}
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
        }}
      >
        {visible.map((item, index) => (
          <FinderRow
            key={key(item)}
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
        ))}
      </div>
      {!results.length && !loading && !error && (
        <p className="fn-empty" role="status">
          {listing ? 'No tags yet' : query || tag ? 'No matches' : 'No other notes yet'}
        </p>
      )}
    </Modal>
  )
}
