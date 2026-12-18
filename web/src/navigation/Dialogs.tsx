import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Fuse from 'fuse.js'
import { ArrowRight, CornerDownLeft, Files, RotateCcw, Search, X } from 'lucide-react'
import type { Entry, Hit, NavigationProps, Vault } from '../types'
import {
  basename,
  dirname,
  fileIcon,
  filename,
  invalidParent,
  join,
  label,
  message,
  pathError,
} from './files'
import type { Tree } from './files'

interface Props {
  tree: Tree
  vault: Vault
  close: () => void
}

export function Dialog({
  title,
  close,
  children,
  anchor,
  wide,
}: {
  title: string
  close: () => void
  children: ReactNode
  anchor?: { x: number; y: number }
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    const input = el.querySelector<HTMLElement>('[data-focus]')
    input?.focus({ preventScroll: true })
    if (input instanceof HTMLInputElement) input.select()
    function position() {
      if (!anchor) return
      el.style.left = `${Math.max(8, Math.min(anchor.x, window.innerWidth - el.offsetWidth - 8))}px`
      el.style.top = `${Math.max(8, Math.min(anchor.y, window.innerHeight - el.offsetHeight - 8))}px`
    }
    if (anchor) {
      position()
      window.addEventListener('resize', position)
    }
    return () => {
      if (anchor) window.removeEventListener('resize', position)
      el.close()
    }
  }, [anchor])

  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      className={`fn-dialog ${anchor ? 'fn-context' : wide ? 'fn-wide' : ''}`}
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
        {!anchor && (
          <header>
            <h2>{title}</h2>
            <button type="button" className="icon" title="Close" aria-label="Close" onClick={close}>
              <X size={17} />
            </button>
          </header>
        )}
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

export type OperationDialog =
  | { type: 'new'; kind: 'folder' | 'note'; parent: string }
  | { type: 'rename' | 'move' | 'trash'; entry: Entry }

export function Operation({
  tree,
  vault,
  close,
  action,
  completed,
}: Props & {
  action: OperationDialog
  completed: (entry: Entry) => void
}) {
  const original = action.type === 'new' ? undefined : action.entry
  const kind = action.type === 'new' ? action.kind : action.entry.kind
  const title =
    action.type === 'new'
      ? `New ${kind}`
      : action.type === 'trash'
        ? 'Move to trash?'
        : action.type === 'rename'
          ? 'Rename'
          : 'Move to'
  const [folder, setFolder] = useState(
    action.type === 'new' ? action.parent : dirname(action.entry.path),
  )
  const [name, setName] = useState(original ? label(original) : '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const moving = action.type === 'move'
  const trashing = action.type === 'trash'
  const file = moving ? basename(action.entry.path) : filename(name, kind, original?.path)
  const path = join(folder, file)
  const stale = original && tree.byId.get(original.id)?.path !== original.path

  async function submit() {
    if (busy) return
    if (!trashing) {
      const problem = pathError(tree, folder, file, original)
      if (problem) {
        setError(problem)
        return
      }
    }
    setBusy(true)
    try {
      if (action.type === 'trash') await vault.trash(action.entry.id)
      else if (action.type === 'new') completed(await vault.create(path, action.kind))
      else {
        await vault.move(action.entry.id, path)
        completed({ ...action.entry, path })
      }
      close()
    } catch (reason) {
      setError(message(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={title}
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
        {original && <p className="fn-path">{original.path}</p>}
        {trashing && (
          <p>
            {kind === 'folder' ? 'The folder and its contents' : 'This file'} can be restored from Trash.
          </p>
        )}
        {!trashing && !moving && (
          <label>
            Name
            <input
              data-focus
              required
              autoComplete="off"
              value={name}
              placeholder={kind === 'folder' ? 'Folder name' : 'Untitled'}
              onChange={(event) => {
                setName(event.target.value)
                setError('')
              }}
            />
          </label>
        )}
        {(moving || action.type === 'new') && (
          <label>
            Folder
            <select
              data-focus={moving || undefined}
              value={folder}
              onChange={(event) => {
                setFolder(event.target.value)
                setError('')
              }}
            >
              <option value="">Vault root</option>
              {tree.folders.map((item) =>
                !original || !invalidParent(original, item.path) ? (
                  <option key={item.id} value={item.path}>
                    {item.path}
                  </option>
                ) : null,
              )}
            </select>
          </label>
        )}
        {(stale || error) && (
          <p role="alert">{stale ? 'This item moved or was deleted. Reopen it to continue.' : error}</p>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            className={`primary${trashing ? ' fn-destructive' : ''}`}
            type="submit"
            disabled={busy || stale || (!trashing && (!name.trim() || path === original?.path))}
          >
            {trashing ? 'Move to trash' : moving ? 'Move' : original ? 'Rename' : 'Create'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

export function Trash({ tree, vault, close }: Props) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  async function restore(entry: Entry) {
    setBusy(entry.id)
    setError('')
    try {
      await vault.restore(entry.id)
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
          const Icon = fileIcon(item)
          return (
            <div key={item.id} className="fn-result">
              <Icon size={17} />
              <div>
                <strong>{label(item)}</strong>
                <small>{item.path}</small>
              </div>
              <button
                type="button"
                aria-label={`Restore ${item.path}`}
                disabled={!!busy}
                onClick={() => void restore(item)}
              >
                <RotateCcw size={14} /> {busy === item.id ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          )
        })}
      </div>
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
  quick,
  tree,
  vault,
  close,
  onOpen,
}: Props & { quick: boolean; onOpen: NavigationProps['onOpen'] }) {
  const [text, setText] = useState('')
  const [folder, setFolder] = useState('')
  const [cursor, setCursor] = useState(0)
  const [limit, setLimit] = useState(50)
  const [found, setFound] = useState<Matches>()
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const query = text.trim()
  const files = useMemo(
    () => (quick ? Array.from(tree.byId.values()).filter((item) => item.kind !== 'folder') : []),
    [tree, quick],
  )
  const fuse = useMemo(
    () =>
      quick
        ? new Fuse(files, {
            keys: [{ name: 'name', weight: 2, getFn: label }, 'path'],
            threshold: 0.4,
            ignoreLocation: true,
          })
        : null,
    [files, quick],
  )
  const suggestions = useMemo(
    () => (query && fuse ? fuse.search(query).map((hit) => hit.item) : files),
    [fuse, query, files],
  )
  const results: (Entry | Hit)[] = quick ? suggestions : (found?.hits ?? [])
  const current = Math.min(cursor, results.length - 1)
  const shown = Math.max(limit, current + 1)
  const visible = shown >= results.length ? results : results.slice(0, shown)
  const pattern = useMemo(
    () => new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'iu'),
    [query],
  )
  const search = useEffectEvent((q: string, parent: string) => vault.search(q, parent))
  useEffect(() => {
    if (quick || !query) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await search(query, folder)
        if (!cancelled) setFound(result)
      } catch (reason) {
        if (!cancelled) setFound({ hits: [], partial: false, error: message(reason) })
      }
    }, 160)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, folder, quick, vault.online])
  useLayoutEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, query, folder, found])

  function open(item: Entry | Hit) {
    close()
    if ('from' in item) onOpen(item.id, item.from, item.from + query.length)
    else onOpen(item.id)
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !results.length) return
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
    <Dialog title={quick ? 'Quick open' : 'Search vault'} close={close} wide>
      <div className="fn-query">
        {quick ? <Files size={17} /> : <Search size={17} />}
        <input
          data-focus
          aria-label={quick ? 'Find a file' : 'Search text'}
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-activedescendant={current < 0 ? undefined : `${listId}-${current}`}
          placeholder={quick ? 'Find a file by name or path…' : 'Search all notes…'}
          value={text}
          onKeyDown={navigate}
          onChange={(event) => {
            if (query !== event.target.value.trim()) setFound(undefined)
            setText(event.target.value)
            setCursor(0)
            setLimit(50)
          }}
        />
        {!quick && (
          <select
            aria-label="Search folder"
            value={folder}
            onChange={(event) => {
              setFolder(event.target.value)
              setFound(undefined)
              setCursor(0)
              setLimit(50)
            }}
          >
            <option value="">All folders</option>
            {tree.folders.map((item) => (
              <option value={item.path} key={item.id}>
                {item.path}
              </option>
            ))}
          </select>
        )}
      </div>
      {found?.partial && <p role="status">Partial results · Only cached notes were searched.</p>}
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
          const entry = 'kind' in item ? item : tree.byId.get(item.id)
          const Icon = entry ? fileIcon(entry) : Files
          return (
            <div
              className="fn-result"
              role="option"
              aria-selected={index === current}
              id={`${listId}-${index}`}
              aria-posinset={index + 1}
              aria-setsize={results.length}
              key={`${item.id}:${index}`}
              onClick={() => open(item)}
            >
              <Icon size={17} />
              <div>
                <strong>{entry ? label(entry) : basename(item.path)}</strong>
                <small>{item.path}</small>
                {'excerpt' in item && item.excerpt && <span>{highlight(item.excerpt, pattern)}</span>}
              </div>
              {index === current ? <CornerDownLeft size={15} /> : <ArrowRight size={15} />}
            </div>
          )
        })}
      </div>
      {!results.length && (
        <p className="fn-empty" role="status">
          {quick
            ? 'No files found.'
            : !query
              ? 'Type a phrase to search your notes.'
              : !found
                ? 'Searching…'
                : (found.error ?? 'No matches found.')}
        </p>
      )}
    </Dialog>
  )
}
