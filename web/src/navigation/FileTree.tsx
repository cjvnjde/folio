import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react'
import type { Entry, NavigationProps, Vault } from '../types'
import { basename, dirname, fileIcon, filename, join, label, message, pathError } from './files'
import type { Tree } from './files'

export interface TreeHandle {
  reveal: (path: string, focus?: boolean) => void
  collapse: () => void
  rename: (entry: Entry) => boolean
}

interface TreeProps {
  tree: Tree
  active: string
  storageKey: string
  move: Vault['move']
  onOpen: NavigationProps['onOpen']
  onError: NavigationProps['onError']
  menu: (entry: Entry, x: number, y: number) => void
  trash: (entry: Entry) => void
  upload: (files: File[], folder: string) => Promise<void>
}

function Rename({
  entry,
  tree,
  move,
  finish,
}: Pick<TreeProps, 'tree' | 'move'> & { entry: Entry; finish: (focus: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    input.current!.focus()
    input.current!.select()
  }, [])
  async function save() {
    if (busy) return
    const name = filename(input.current!.value, entry.kind, entry.path)
    const parent = dirname(entry.path)
    const problem = pathError(tree, parent, name, entry)
    if (problem) {
      setError(problem)
      return
    }
    const path = join(parent, name)
    try {
      if (entry.path !== path) {
        setBusy(true)
        await move(entry.id, path)
      }
      finish(true)
    } catch (reason) {
      setError(message(reason))
      setBusy(false)
    }
  }
  return (
    <div
      className="fn-rename"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          void save()
        }
        if (event.key === 'Escape' && !busy) {
          event.preventDefault()
          finish(true)
        }
      }}
    >
      <input
        ref={input}
        aria-label="Rename"
        readOnly={busy}
        autoComplete="off"
        defaultValue={label(entry)}
        onBlur={() => {
          if (!busy) finish(false)
        }}
        onChange={() => setError('')}
      />
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

const transferType = 'application/x-folio-id'
interface Target {
  folder: string
  problem?: string
  upload: boolean
}

function useDrop({ tree, move, upload, onError }: TreeProps, expand: (path: string) => void) {
  const source = useRef('')
  const frame = useRef(0)
  const timer = useRef(0)
  const hover = useRef('')
  const [target, setTarget] = useState<Target>()
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      clearTimeout(timer.current)
    },
    [],
  )

  function reset() {
    cancelAnimationFrame(frame.current)
    clearTimeout(timer.current)
    hover.current = ''
    setTarget(undefined)
  }
  function destination(event: DragEvent<HTMLDivElement>, id: string) {
    const row = (event.target as Element).closest<HTMLElement>('[data-entry]')
    const entry = tree.byId.get(row?.dataset.entry ?? '')
    const folder = !entry ? '' : entry.kind === 'folder' ? entry.path : dirname(entry.path)
    const item = tree.byId.get(id)
    const problem = item && pathError(tree, folder, basename(item.path), item)
    return { folder, problem, upload: !id }
  }
  function over(event: DragEvent<HTMLDivElement>) {
    if (!source.current && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const next = destination(event, source.current)
    event.dataTransfer.dropEffect = next.problem ? 'none' : next.upload ? 'copy' : 'move'
    if (
      target?.folder !== next.folder ||
      target.problem !== next.problem ||
      target.upload !== next.upload
    )
      setTarget(next)
    if (hover.current !== next.folder) {
      clearTimeout(timer.current)
      hover.current = next.folder
      if (next.folder && !next.problem) timer.current = window.setTimeout(() => expand(next.folder), 550)
    }
    const scroller = event.currentTarget.firstElementChild!
    const bounds = scroller.getBoundingClientRect()
    const delta =
      event.clientY < bounds.top + 30
        ? -7
        : event.clientY > bounds.bottom - 30 && event.clientY <= bounds.bottom
          ? 7
          : 0
    cancelAnimationFrame(frame.current)
    if (delta) {
      const scroll = () => {
        scroller.scrollTop += delta
        frame.current = requestAnimationFrame(scroll)
      }
      frame.current = requestAnimationFrame(scroll)
    }
  }
  async function drop(event: DragEvent<HTMLDivElement>) {
    const id = event.dataTransfer.getData(transferType)
    if (!id && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    reset()
    source.current = ''
    const { folder, problem } = destination(event, id)
    if (problem) {
      onError(problem)
      return
    }
    try {
      if (!id) await upload(Array.from(event.dataTransfer.files), folder)
      else {
        const item = tree.byId.get(id)
        if (!item || dirname(item.path) === folder) return
        await move(id, join(folder, basename(item.path)))
      }
      expand(folder)
    } catch (reason) {
      onError(message(reason))
    }
  }
  return {
    target,
    start(event: DragEvent, entry: Entry) {
      source.current = entry.id
      event.dataTransfer.setData(transferType, entry.id)
      event.dataTransfer.effectAllowed = 'copyMove'
    },
    events: {
      onDragOver: over,
      onDrop: drop,
      onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          reset()
      },
      onDragEnd() {
        source.current = ''
        reset()
      },
    },
  }
}

function readExpanded(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    return new Set()
  } // Storage may be blocked by browser privacy settings.
}

interface Row {
  entry: Entry
  level: number
  position: number
  count: number
}

export default memo(
  forwardRef<TreeHandle, TreeProps>(function FileTree(props, ref) {
    const { tree, active, storageKey, move, menu, trash, onOpen } = props
    const root = useRef<HTMLDivElement>(null)
    const [expanded, setExpanded] = useState(() => readExpanded(storageKey))
    const [focus, setFocus] = useState('')
    const [editing, setEditing] = useState('')
    const [reveal, setReveal] = useState<{ path: string; focus: boolean }>()
    const activePath = tree.byId.get(active)?.path
    const rows = useMemo(() => {
      const result: Row[] = []
      function walk(folder: string, level: number) {
        const entries = tree.children.get(folder)
        entries?.forEach((entry, index) => {
          result.push({ entry, level, position: index + 1, count: entries.length })
          if (entry.kind === 'folder' && expanded.has(entry.id)) walk(entry.path, level + 1)
        })
      }
      walk('', 1)
      return result
    }, [tree, expanded])
    const tabStop = rows.some((row) => row.entry.id === focus)
      ? focus
      : rows.some((row) => row.entry.id === active)
        ? active
        : rows[0]?.entry.id
    const typeAhead = useRef({ text: '', time: 0 })

    useEffect(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify([...expanded]))
      } catch {
        /* Keep the in-memory state if browser storage is unavailable. */
      }
    }, [storageKey, expanded])

    const expand = useCallback(
      (path: string) => {
        setExpanded((previous) => {
          let next = previous
          for (let current = path; current; current = dirname(current)) {
            const entry = tree.paths.get(current)
            if (entry?.kind !== 'folder' || previous.has(entry.id)) continue
            if (next === previous) next = new Set(previous)
            next.add(entry.id)
          }
          return next
        })
      },
      [tree],
    )
    const drag = useDrop(props, expand)
    useLayoutEffect(() => {
      if (activePath) setReveal({ path: activePath, focus: false })
    }, [activePath])
    useLayoutEffect(() => {
      if (!reveal) return
      const index = rows.findIndex((row) => row.entry.path === reveal.path)
      if (index === -1) {
        expand(reveal.path)
        return
      }
      const item = root.current!.children[index] as HTMLElement
      if (reveal.focus) item.focus({ preventScroll: true })
      item.scrollIntoView({ block: 'nearest' })
      setReveal(undefined)
    }, [reveal, rows, expand])
    useImperativeHandle(
      ref,
      () => ({
        reveal(path, focus = true) {
          expand(path)
          setReveal({ path, focus })
        },
        collapse() {
          setExpanded(new Set())
        },
        rename(entry) {
          if (!root.current?.offsetWidth || !rows.some((row) => row.entry.id === entry.id)) return false
          setEditing(entry.id)
          return true
        },
      }),
      [expand, rows],
    )

    function toggle(entry: Entry) {
      setExpanded((previous) => {
        const next = new Set(previous)
        if (!next.delete(entry.id)) next.add(entry.id)
        return next
      })
    }
    function keys(event: KeyboardEvent<HTMLDivElement>, index: number) {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const entry = rows[index].entry
      let next = index
      switch (event.key) {
        case 'ArrowUp':
          next--
          break
        case 'ArrowDown':
          next++
          break
        case 'Home':
          next = 0
          break
        case 'End':
          next = rows.length - 1
          break
        case 'ArrowLeft':
          if (expanded.has(entry.id)) toggle(entry)
          else next = rows.findIndex((row) => row.entry.path === dirname(entry.path))
          break
        case 'ArrowRight':
          if (entry.kind === 'folder') {
            if (!expanded.has(entry.id)) toggle(entry)
            else if (tree.children.has(entry.path)) next++
          }
          break
        case 'F2':
          setEditing(entry.id)
          break
        case 'Delete':
          trash(entry)
          break
        case 'ContextMenu':
        case 'F10': {
          if (event.key === 'F10' && !event.shiftKey) return
          const rect = event.currentTarget.getBoundingClientRect()
          menu(entry, rect.right - 24, rect.bottom)
          break
        }
        case 'Enter':
        case ' ':
          if (event.target !== event.currentTarget) return
          if (entry.kind === 'folder') toggle(entry)
          else onOpen(entry.id)
          break
        default: {
          if (event.key.length !== 1) return
          const state = typeAhead.current
          const now = performance.now()
          state.text = (now - state.time < 700 ? state.text : '') + event.key.toLocaleLowerCase()
          state.time = now
          for (let step = 1; step <= rows.length; step++) {
            const candidate = (index + step) % rows.length
            if (label(rows[candidate].entry).toLocaleLowerCase().startsWith(state.text)) {
              next = candidate
              break
            }
          }
        }
      }
      event.preventDefault()
      event.stopPropagation()
      if (next !== index && rows[next]) (root.current!.children[next] as HTMLElement).focus()
    }

    return (
      <div className="fn-tree-wrap" {...drag.events}>
        <div ref={root} className="fn-tree" role="tree" aria-label="Files">
          {rows.map(({ entry, level, position, count }, index) => {
            const folder = entry.kind === 'folder'
            const open = folder && expanded.has(entry.id)
            const isEditing = editing === entry.id
            const Icon = fileIcon(entry, open)
            const Chevron = open ? ChevronDown : ChevronRight
            const title = label(entry)
            return (
              <div
                key={entry.id}
                role="treeitem"
                data-entry={entry.id}
                title={entry.path}
                aria-label={title}
                className={`fn-item${drag.target?.folder === entry.path && !drag.target.problem ? ' fn-target' : ''}`}
                tabIndex={!isEditing && tabStop === entry.id ? 0 : -1}
                aria-selected={active === entry.id}
                aria-expanded={folder ? open : undefined}
                aria-level={level}
                aria-setsize={count}
                aria-posinset={position}
                style={{ paddingInlineStart: `min(${5 + 15 * (level - 1)}px, 42%)` }}
                onFocus={() => setFocus(entry.id)}
                onKeyDown={(event) => keys(event, index)}
                onClick={() => {
                  if (folder) toggle(entry)
                  else onOpen(entry.id)
                }}
                onContextMenu={(event) => {
                  if (isEditing) return
                  event.preventDefault()
                  event.currentTarget.focus()
                  menu(entry, event.clientX, event.clientY)
                }}
                draggable={!isEditing}
                onDragStart={(event) => drag.start(event, entry)}
              >
                {folder ? <Chevron className="fn-arrow" size={14} /> : <span className="fn-arrow" />}
                <Icon size={16} />
                {isEditing ? (
                  <Rename
                    entry={entry}
                    tree={tree}
                    move={move}
                    finish={(restore) => {
                      setEditing('')
                      if (restore)
                        root.current
                          ?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entry.id)}"]`)
                          ?.focus()
                    }}
                  />
                ) : (
                  <>
                    <span className="fn-label">{title}</span>
                    <button
                      className="icon fn-more"
                      type="button"
                      aria-label={`Actions for ${title}`}
                      aria-haspopup="menu"
                      title="Actions (Shift+F10)"
                      tabIndex={entry.id === tabStop ? 0 : -1}
                      onClick={(event) => {
                        event.stopPropagation()
                        const rect = event.currentTarget.getBoundingClientRect()
                        menu(entry, rect.right, rect.bottom)
                      }}
                    >
                      <Ellipsis size={16} />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
        {drag.target && (
          <div className={`fn-drop${drag.target.problem ? ' fn-bad' : ''}`}>
            {drag.target.problem ??
              `${drag.target.upload ? 'Upload' : 'Move'} to /${drag.target.folder}`}
            {drag.target.folder && <small>Drop here for vault root</small>}
          </div>
        )}
      </div>
    )
  }),
)
