import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import Fuse from 'fuse.js'
import { Search, X } from 'lucide-react'
import type { Entry, Hit, Tag } from '../api'
import { errorMessage } from '../lib/errors'
import { matchTags } from '../markdown/tags'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { validatePath } from '../vault/validation'
import { FinderRow } from './FinderRow'
import { wordPattern } from './Marked'
import { filename, pathError, presentation, type Tree } from './tree'
import type { NavigationProps } from './types'

interface Matches {
  hits: Hit[]
  partial: boolean
  error?: string
}
// A note or folder found by name, a place in a note, a tag to search in, or the
// name for a new note.
export type Result = Entry | Hit | Tag | { create: string }
const key = (item: Result) => ('create' in item ? '+' : 'notes' in item ? '#' + item.name : item.id)

// All words have to be in a name, in any order. Those with the words as they
// were typed come first.
function byName(fuse: Fuse<Entry>, query: string) {
  const phrase = query.replace(/\s+/g, ' ').toLowerCase()
  const names = fuse.search({ $and: phrase.split(' ').map((name) => ({ name })) }).map((hit) => hit.item)
  const typed = (entry: Entry) => Number(presentation(entry).title.toLowerCase().includes(phrase))
  return names.sort((a, b) => typed(b) - typed(a))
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

/** Finds notes and folders by name and text, and notes by tag. */
export function Finder({
  tree,
  vault,
  recent,
  tag: initial,
  close,
  onOpen,
  onFolder,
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
  onCreate: (name: string) => void
}) {
  const [text, setText] = useState('')
  const [cursor, setCursor] = useState(0)
  const [limit, setLimit] = useState(50)
  const [found, setFound] = useState<Matches>()
  // The tag to search in, and the notes that have it.
  const [tag, setTag] = useState(initial)
  const [tagged, setTagged] = useState<Matches>()
  const [tags, setTags] = useState<Awaited<ReturnType<Vault['tags']>>>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  // A "#" lists the tags. What isn't one is ordinary text to look for.
  const typed = tag ? null : /^#(\S*)$/.exec(text.trim())?.[1]
  const listed = useMemo(() => (typed == null || !tags ? [] : matchTags(tags.tags, typed)), [typed, tags])
  const listing = typed != null && (!typed || !tags || listed.length > 0)
  const query = listing ? '' : text.trim()
  const files = useMemo(() => {
    const all = Array.from(tree.byId.values())
    if (!tag) return all
    const ids = new Set(tagged?.hits.map((hit) => hit.id))
    return all.filter((entry) => ids.has(entry.id))
  }, [tree, tag, tagged])
  const fuse = useMemo(
    () =>
      new Fuse(files, {
        keys: [{ name: 'name', getFn: (entry) => presentation(entry).title }],
        threshold: 0.4,
        ignoreLocation: true,
      }),
    [files],
  )
  const matches = useMemo((): Result[] => {
    if (listing) return listed
    if (!query && tagged) return tagged.hits.filter((hit) => tree.byId.has(hit.id))
    const names = query ? byName(fuse, query) : recent
    if (!found?.hits.length) return names
    const live = new Map(files.map((entry) => [entry.id, entry.kind]))
    const seen = new Set(names.map((entry) => entry.id))
    const items: Result[] = [...names]
    for (const hit of found.hits) {
      if (seen.has(hit.id) || live.get(hit.id) !== 'note') continue
      items.push(hit)
      seen.add(hit.id)
    }
    return items
  }, [listing, listed, query, tagged, tree, fuse, files, recent, found])
  const searched = !!query && !!found && !found.error
  const creatable = useMemo(
    () => searched && !tag && !matches.length && available(query, tree, vault.entries),
    [searched, tag, matches, query, tree, vault.entries],
  )
  // The list stays as it is until there is something else to show.
  const loading = listing ? !tags : !!tag && !tagged
  const last = useRef(matches)
  const results = loading ? last.current : creatable ? [{ create: query }] : matches
  useLayoutEffect(() => void (last.current = results))
  const current = Math.min(cursor, results.length - 1)
  const shown = Math.max(limit, current + 1)
  const visible = shown >= results.length ? results : results.slice(0, shown)
  const pattern = useMemo(() => (query ? wordPattern(query) : undefined), [query])
  const search = useEffectEvent((q: string, signal: AbortSignal) => vault.search(q, '', signal))
  const openPending = useRef(false)
  const openFirstHit = useEffectEvent((hits: Hit[]) => {
    const hit = hits.find((item) => files.some((entry) => entry.id === item.id && entry.kind === 'note'))
    if (hit) open(hit)
  })
  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await search(query, controller.signal)
        if (cancelled) return
        setFound(result)
        if (openPending.current) {
          openPending.current = false
          openFirstHit(result.hits)
        }
      } catch (reason) {
        if (cancelled) return
        openPending.current = false
        setFound({ hits: [], partial: false, error: errorMessage(reason) })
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
    allTags(controller.signal).then(setTags, () => {
      if (!controller.signal.aborted) setTags({ tags: [], partial: false })
    })
    return () => controller.abort()
  }, [tagging, vault.online, allTags])
  useLayoutEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, query, found])

  function type(value: string) {
    openPending.current = false
    if (text.trim() !== value.trim()) setFound(undefined)
    setText(value)
    setCursor(0)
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
    else if ('from' in item) onOpen(item.id, item.from)
    else if (item.kind === 'folder') onFolder(item.path)
    else onOpen(item.id)
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Backspace' && tag && !text && !event.repeat) {
      event.preventDefault()
      choose()
      return
    }
    if (loading || !results.length) {
      if (event.key === 'Enter' && query && !found) {
        event.preventDefault()
        openPending.current = true
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setCursor((current + step + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(results[current])
    }
  }
  const source = listing ? tags : query ? found : tagged
  const error = found?.error || (tag && tagged?.error)
  return (
    <Modal title="Search vault" close={close} size="list">
      <div className="fn-query">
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
          aria-label={tag ? `Search notes with the tag ${tag}` : 'Search notes and folders, or # for tags'}
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-activedescendant={current < 0 ? undefined : `${listId}-${current}`}
          placeholder={tag ? 'Search in these notes…' : 'Search notes, or # for tags…'}
          value={text}
          onKeyDown={navigate}
          onChange={(event) => type(event.target.value)}
        />
      </div>
      {source?.partial && <p role="status">Only cached notes were searched.</p>}
      {error && <p role="alert">{error}</p>}
      <div
        className="fn-results"
        role="listbox"
        aria-label="Results"
        id={listId}
        ref={list}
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
            onClick={() => open(item)}
          />
        ))}
      </div>
      {!results.length && !error && (
        <p className={'fn-empty' + (loading ? ' fn-wait' : '')} role="status">
          {loading || (query && !found)
            ? 'Searching…'
            : listing
              ? 'No tags yet'
              : query || tag
                ? 'No matches'
                : 'No other notes yet'}
        </p>
      )}
    </Modal>
  )
}
