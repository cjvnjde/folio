import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import Fuse from 'fuse.js'
import { CornerDownLeft, Hash, RotateCcw, Search, X } from 'lucide-react'
import type { Entry, Hit, Tag } from '../api'
import type { Vault } from '../sync/types'
import type { NavigationProps } from './types'
import { emptyTrash } from '../api'
import { Modal } from '../ui/Modal'
import { pageImage } from '../icons/pageIcons'
import { snippet } from '../markdown/plain'
import { Select } from '../ui/Select'
import { matchTags, noteCount } from '../markdown/tags'
import { invalidParent, pathError, presentation } from './files'
import { basename, dirname, join } from '../vault/paths'
import { errorMessage } from '../lib/errors'
import type { Tree } from './files'

interface Props {
  tree: Tree
  vault: Vault
  close: () => void
}

export type OperationDialog = { type: 'move'; entry: Entry }

export function Operation({
  tree,
  vault,
  close,
  action,
  completed,
}: Props & {
  action: OperationDialog
  completed: (path: string) => void
}) {
  const original = action.entry
  const [folder, setFolder] = useState(dirname(original.path))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const file = basename(original.path)
  const path = join(folder, file)
  const stale = tree.byId.get(original.id)?.path !== original.path

  async function submit() {
    if (busy) return
    const problem = pathError(tree, folder, file, original)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    try {
      await vault.move(original.id, path)
      completed(path)
      close()
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Move to"
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <p className="fn-path">{original.path}</p>
        <label>
          Folder
          <Select
            data-focus
            value={folder}
            options={[
              { value: '', label: 'Vault root' },
              ...tree.folders.filter((item) => !invalidParent(original, item.path)).map((item) => item.path),
            ]}
            onChange={(path) => {
              setFolder(path)
              setError('')
            }}
          />
        </label>
        {(stale || error) && (
          <p role="alert">{stale ? 'This item moved or was deleted. Reopen it to continue.' : error}</p>
        )}
        <footer>
          <button className="primary" type="submit" disabled={busy || stale || path === original.path}>
            Move
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Trash({ tree, vault, close }: Props) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  async function apply(entry?: Entry) {
    setBusy(entry?.id ?? 'clear')
    setError('')
    try {
      if (entry) await vault.restore(entry.id)
      else {
        await vault.sync()
        await emptyTrash()
        await vault.sync()
      }
      setConfirm(false)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal title="Trash" close={close} size="list">
      {error && <p role="alert">{error}</p>}
      <div className="fn-results">
        {tree.trash.length === 0 && (
          <p className="fn-empty" role="status">
            Trash is empty
          </p>
        )}
        {tree.trash.map((item) => {
          const { icon, title, Glyph } = presentation(item)
          return (
            <div key={item.id} className="fn-result">
              {pageImage(tree.paths, item, vault) || icon || <Glyph size={17} />}
              <div>
                <strong>{title}</strong>
                <small>{dirname(item.path)}</small>
              </div>
              <button
                type="button"
                aria-label={`Restore ${item.path}`}
                disabled={!!busy}
                onClick={() => void apply(item)}
              >
                <RotateCcw size={14} /> {busy === item.id ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          )
        })}
      </div>
      {tree.trash.length > 0 && (
        <footer className="fn-trash-tools">
          {confirm ? (
            <>
              <span>Permanently delete everything in the trash?</span>
              <button disabled={!!busy} onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button className="primary fn-destructive" disabled={!!busy} onClick={() => void apply()}>
                {busy === 'clear' ? 'Clearing…' : 'Delete permanently'}
              </button>
            </>
          ) : (
            <>
              <span>Items are kept for 30 days.</span>
              <button disabled={!!busy || !vault.online || vault.expired} onClick={() => setConfirm(true)}>
                Clear trash
              </button>
            </>
          )}
        </footer>
      )}
    </Modal>
  )
}

function highlight(excerpt: string, pattern: RegExp) {
  const parts = excerpt.split(pattern)
  return parts.map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))
}

interface Matches {
  hits: Hit[]
  partial: boolean
  error?: string
}
type Row = Entry | Hit | Tag

export function Finder({
  tree,
  vault,
  tag: initial,
  close,
  onOpen,
  onFolder,
}: Props & { tag?: string; onOpen: NavigationProps['onOpen']; onFolder: (path: string) => void }) {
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
  const matches = useMemo((): Row[] => {
    if (listing) return listed
    if (!query && tagged) return tagged.hits.filter((hit) => tree.byId.has(hit.id))
    const names = query ? fuse.search(query).map((hit) => hit.item) : files
    if (!found?.hits.length) return names
    const live = new Map(files.map((entry) => [entry.id, entry.kind]))
    const seen = new Set(names.map((entry) => entry.id))
    const items: Row[] = [...names]
    for (const hit of found.hits) {
      if (seen.has(hit.id) || live.get(hit.id) !== 'note') continue
      items.push(hit)
      seen.add(hit.id)
    }
    return items
  }, [listing, listed, query, tagged, tree, fuse, files, found])
  // The list stays as it is until there is something else to show.
  const loading = listing ? !tags : !!tag && !tagged
  const last = useRef(matches)
  const results = loading ? last.current : matches
  useLayoutEffect(() => void (last.current = results))
  const current = Math.min(cursor, results.length - 1)
  const shown = Math.max(limit, current + 1)
  const visible = shown >= results.length ? results : results.slice(0, shown)
  const pattern = useMemo(
    () => new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'iu'),
    [query],
  )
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
  function open(item: Row) {
    if ('notes' in item) return choose(item.name)
    close()
    // Approximate hits provide a useful jump position, not an exact selection.
    if ('from' in item) onOpen(item.id, item.from)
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
        {visible.map((item, index) => {
          const option = {
            className: 'fn-result',
            role: 'option',
            'aria-selected': index === current,
            id: `${listId}-${index}`,
            'aria-posinset': index + 1,
            'aria-setsize': results.length,
            onClick: () => open(item),
          }
          if ('notes' in item)
            return (
              <div key={'#' + item.name} {...option}>
                <Hash size={17} />
                <div>{item.name}</div>
                <small>{noteCount(item)}</small>
              </div>
            )
          const entry = 'kind' in item ? item : tree.byId.get(item.id)
          if (!entry) return
          const { icon, title, Glyph } = presentation(entry)
          return (
            <div key={item.id} {...option}>
              {pageImage(tree.paths, entry, vault) || icon || <Glyph size={17} />}
              <div>
                <strong>{title}</strong>
                <small>{dirname(entry.path)}</small>
                {'excerpt' in item && item.excerpt && (
                  <span>
                    {query ? highlight(snippet(item.excerpt, pattern), pattern) : snippet(item.excerpt)}
                  </span>
                )}
              </div>
              {index === current && <CornerDownLeft size={15} />}
            </div>
          )
        })}
      </div>
      {!results.length && !error && (
        <p className={'fn-empty' + (loading ? ' fn-wait' : '')} role="status">
          {loading || (query && !found) ? 'Searching…' : listing ? 'No tags yet' : 'No matches'}
        </p>
      )}
    </Modal>
  )
}
