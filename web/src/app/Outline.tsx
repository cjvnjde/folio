import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { ChevronRight, ListTree } from 'lucide-react'
import type { Document } from '../api'
import type { EditorRef } from '../editor/types'
import { headings } from '../markdown/headings'
import { isStill, timing } from '../ui/motion'
import { PanelHeader } from '../ui/PanelHeader'
import { activeOutline, buildOutline, type OutlineNode } from './outlineTree'

const levelStyle = (level: number) => ({ '--level': level }) as CSSProperties
const emptySet: ReadonlySet<string> = new Set()
const moving = new WeakMap<Element, { comes: boolean; motion: Animation }>()

function animateGroup(element: HTMLElement, comes: boolean) {
  const before = moving.get(element)
  if (before?.motion.playState === 'running' && before.comes === comes) return
  const now = before?.motion.playState === 'running' ? element.getBoundingClientRect().height : undefined
  before?.motion.cancel()
  const full = element.offsetHeight
  if (!full) return
  const at = (height: number) => ({
    height: `${height}px`,
    minHeight: 0,
    opacity: height / full,
  })
  element.style.overflow = 'clip'
  const motion = element.animate([at(now ?? (comes ? 0 : full)), at(comes ? full : 0)], {
    ...timing,
    fill: comes ? 'none' : 'forwards',
  })
  motion.onfinish = () => comes && element.style.removeProperty('overflow')
  moving.set(element, { comes, motion })
}

/** Keeps closing heading branches mounted for the fold animation while inert. */
function useOutlineFolding(
  root: RefObject<HTMLElement | null>,
  docId: string,
  collapsed: ReadonlySet<string>,
) {
  const [last, setLast] = useState({ docId, collapsed })
  const [going, setGoing] = useState<ReadonlySet<string>>(emptySet)
  if (last.docId !== docId || last.collapsed !== collapsed) {
    const sameNote = last.docId === docId
    const nextGoing = new Set<string>()
    if (sameNote && !isStill()) {
      for (const key of collapsed) if (!last.collapsed.has(key) || going.has(key)) nextGoing.add(key)
    }
    setLast({ docId, collapsed })
    setGoing(nextGoing.size ? nextGoing : emptySet)
  }

  const drawn = useRef(last)
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = { docId, collapsed }
    if (before.docId !== docId || before.collapsed === collapsed || isStill() || !root.current) return
    for (const group of root.current.querySelectorAll<HTMLElement>('[data-outline-group]')) {
      const key = group.dataset.outlineGroup!
      if (going.has(key)) animateGroup(group, false)
      else if (before.collapsed.has(key) && !collapsed.has(key)) animateGroup(group, true)
    }
  }, [root, docId, collapsed, going])

  useEffect(() => {
    if (!going.size) return
    const timer = setTimeout(() => setGoing(emptySet), timing.duration)
    return () => clearTimeout(timer)
  }, [going])

  return going
}

/** The headings of a note. It marks the section being read: the caret's while
    the caret is on screen, otherwise the one in the middle of the page. */
export function Outline({
  doc,
  editor,
  open,
  close,
}: {
  doc: Document
  editor: EditorRef
  open: (anchor: string) => void
  close: () => void
}) {
  const sections = useMemo(() => headings(doc.text), [doc.text])
  const roots = useMemo(() => buildOutline(sections), [sections])
  const hasBranches = useMemo(() => roots.some((node) => node.children.length > 0), [roots])
  const [collapsedByDoc, setCollapsedByDoc] = useState<Record<string, ReadonlySet<string>>>({})
  const collapsed = collapsedByDoc[doc.id] ?? emptySet
  const [offset, setOffset] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  const going = useOutlineFolding(list, doc.id, collapsed)

  useEffect(() => {
    let frame = 0,
      stop: (() => void) | undefined
    const read = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setOffset(editor.current?.readingOffset() ?? -1))
    }
    // A note that is still loading has no editor yet.
    const attach = () => {
      if (!editor.current) return void (frame = requestAnimationFrame(attach))
      stop = editor.current.watchReading(read)
      read()
    }
    attach()
    return () => {
      cancelAnimationFrame(frame)
      stop?.()
    }
  }, [editor, doc.id])

  const active = sections.findLast((h) => h.from <= offset)
  const { current, branch } = useMemo(
    () => activeOutline(roots, active?.from, collapsed),
    [roots, active?.from, collapsed],
  )

  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  function setClosed(key: string, closeBranch: boolean) {
    setCollapsedByDoc((prev) => {
      const next = new Set(prev[doc.id] ?? emptySet)
      if (closeBranch) next.add(key)
      else next.delete(key)
      return { ...prev, [doc.id]: next }
    })
  }

  function toggle(key: string) {
    setClosed(key, !collapsed.has(key))
  }

  function onRowClick(event: MouseEvent, slug: string) {
    if ((event.target as Element).closest('button')) return
    open(slug)
  }

  function onRowKeyDown(event: KeyboardEvent, node: OutlineNode, isOpen: boolean) {
    if (!node.children.length) return
    if (event.key === 'ArrowLeft' && isOpen) {
      event.preventDefault()
      setClosed(node.key, true)
    } else if (event.key === 'ArrowRight' && !isOpen) {
      event.preventDefault()
      setClosed(node.key, false)
    }
  }

  function renderNodes(nodes: readonly OutlineNode[]): ReactNode {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0
      const isOpen = !collapsed.has(node.key)
      const isCurrent = node.key === current
      return (
        <Fragment key={node.key}>
          <div
            className="outline-row"
            style={levelStyle(node.depth)}
            data-current={isCurrent || undefined}
            data-expanded={hasChildren ? isOpen : undefined}
            onClick={(event) => onRowClick(event, node.heading.slug)}
            onKeyDown={(event) => onRowKeyDown(event, node, isOpen)}
          >
            {hasChildren ? (
              <button
                type="button"
                className="outline-toggle"
                aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.heading.title}`}
                aria-expanded={isOpen}
                onClick={() => toggle(node.key)}
              >
                <ChevronRight className="outline-arrow" size={14} />
              </button>
            ) : (
              hasBranches && <span className="outline-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              className="outline-link"
              aria-current={isCurrent ? 'location' : undefined}
              onClick={() => open(node.heading.slug)}
            >
              {node.heading.title}
            </button>
          </div>
          {hasChildren && (isOpen || going.has(node.key)) && (
            <div
              role="group"
              className="outline-inside"
              data-outline-group={node.key}
              data-active-branch={branch === node.key || undefined}
              style={levelStyle(node.depth)}
              inert={!isOpen}
            >
              {renderNodes(node.children)}
            </div>
          )}
        </Fragment>
      )
    })
  }

  return (
    <>
      <PanelHeader title="Contents" close={close} />
      <div className="context-body note-navigation" ref={list}>
        {roots.length ? (
          <div className="outline-tree">{renderNodes(roots)}</div>
        ) : (
          <div className="review-empty">
            <ListTree size={23} />
            <strong>No headings yet</strong>
          </div>
        )}
      </div>
    </>
  )
}
