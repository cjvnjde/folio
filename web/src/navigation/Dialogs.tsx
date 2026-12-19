import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Fuse from 'fuse.js'
import { CornerDownLeft, RotateCcw, Search, X } from 'lucide-react'
import type { Entry, Hit, NavigationProps, Vault } from '../types'
import { api } from '../api'
import { pageImage } from '../pageIcons'
import {
  basename,
  dirname,
  invalidParent,
  join,
  message,
  pathError,
  presentation,
} from './files'
import type { Tree } from './files'

interface Props {
  tree: Tree
  vault: Vault
  close: () => void
}

function Dialog({
  title,
  close,
  children,
  wide,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    const input = el.querySelector<HTMLElement>('[data-focus]')
    input?.focus({ preventScroll: true })
    if (input instanceof HTMLInputElement) input.select()
    return () => el.close()
  }, [])

  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      className={`fn-dialog${wide ? ' fn-wide' : ''}`}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="fn-panel">
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" title="Close" aria-label="Close" onClick={close}>
            <X size={17} />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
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
      setError(message(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog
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
          <select
            data-focus
            value={folder}
            onChange={(event) => {
              setFolder(event.target.value)
              setError('')
            }}
          >
            <option value="">Vault root</option>
            {tree.folders.map((item) =>
              !invalidParent(original, item.path) ? (
                <option key={item.id} value={item.path}>
                  {item.path}
                </option>
              ) : null,
            )}
          </select>
        </label>
        {(stale || error) && (
          <p role="alert">{stale ? 'This item moved or was deleted. Reopen it to continue.' : error}</p>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" type="submit" disabled={busy || stale || path === original.path}>
            Move
          </button>
        </footer>
      </form>
    </Dialog>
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
        await api('/api/trash', { method: 'DELETE' })
        await vault.sync()
      }
      setConfirm(false)
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy('')
    }
  }
  return (
    <Dialog title="Trash" close={close} wide>
      {error && <p role="alert">{error}</p>}
      <div className="fn-results">
        {tree.trash.length === 0 && (
          <p className="fn-empty" role="status">
            Trash is empty.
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
              <span>Permanently delete everything in Trash?</span>
              <button disabled={!!busy} onClick={() => setConfirm(false)}>Cancel</button>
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
    </Dialog>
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

export function Finder({
  tree,
  vault,
  close,
  onOpen,
  onFolder,
}: Props & { onOpen: NavigationProps['onOpen']; onFolder: (path: string) => void }) {
  const [text, setText] = useState('')
  const [cursor, setCursor] = useState(0)
  const [limit, setLimit] = useState(50)
  const [found, setFound] = useState<Matches>()
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const query = text.trim()
  const files = useMemo(() => Array.from(tree.byId.values()), [tree])
  const fuse = useMemo(
    () =>
      new Fuse(files, {
        keys: [{ name: 'name', getFn: (entry) => presentation(entry).title }],
        threshold: 0.4,
        ignoreLocation: true,
      }),
    [files],
  )
  const names = useMemo(
    () => (query ? fuse.search(query).map((hit) => hit.item) : files),
    [query, files, fuse],
  )
  const results = useMemo(() => {
    if (!found?.hits.length) return names
    const seen = new Set(names.map((entry) => entry.id))
    const items: (Entry | Hit)[] = [...names]
    for (const hit of found.hits) {
      if (seen.has(hit.id) || tree.byId.get(hit.id)?.kind !== 'note') continue
      items.push(hit)
      seen.add(hit.id)
    }
    return items
  }, [tree, names, found])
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
    const hit = hits.find((item) => tree.byId.get(item.id)?.kind === 'note')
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
        setFound({ hits: [], partial: false, error: message(reason) })
      }
    }, 160)
    return () => {
      cancelled = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [query, vault.online])
  useLayoutEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, query, found])

  function open(item: Entry | Hit) {
    close()
    // Approximate hits provide a useful jump position, not an exact selection.
    if ('from' in item) onOpen(item.id, item.from)
    else if (item.kind === 'folder') onFolder(item.path)
    else onOpen(item.id)
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (!results.length) {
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
  return (
    <Dialog title="Search vault" close={close} wide>
      <div className="fn-query">
        <Search size={17} />
        <input
          data-focus
          aria-label="Search notes and folders"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-activedescendant={current < 0 ? undefined : `${listId}-${current}`}
          placeholder="Search notes and folders…"
          value={text}
          onKeyDown={navigate}
          onChange={(event) => {
            openPending.current = false
            if (query !== event.target.value.trim()) setFound(undefined)
            setText(event.target.value)
            setCursor(0)
            setLimit(50)
          }}
        />
      </div>
      {found?.partial && <p role="status">Only cached notes were searched.</p>}
      {found?.error && <p role="alert">{found.error}</p>}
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
          const entry = 'kind' in item ? item : tree.byId.get(item.id)!
          const { icon, title, Glyph } = presentation(entry)
          return (
            <div
              className="fn-result"
              role="option"
              aria-selected={index === current}
              id={`${listId}-${index}`}
              aria-posinset={index + 1}
              aria-setsize={results.length}
              key={item.id}
              onClick={() => open(item)}
            >
              {pageImage(tree.paths, entry, vault) || icon || <Glyph size={17} />}
              <div>
                <strong>{title}</strong>
                <small>{dirname(entry.path)}</small>
                {'excerpt' in item && item.excerpt && <span>{highlight(item.excerpt, pattern)}</span>}
              </div>
              {index === current && <CornerDownLeft size={15} />}
            </div>
          )
        })}
      </div>
      {!results.length && !found?.error && (
        <p className="fn-empty" role="status">
          {query && !found ? 'Searching…' : 'No matches found.'}
        </p>
      )}
    </Dialog>
  )
}
