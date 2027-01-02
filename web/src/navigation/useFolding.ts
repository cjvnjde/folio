import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isStill, timing } from '../ui/motion'
import { hasRow, type Tree } from './tree'

/** What the tree still draws while it folds away, by ID. The keyboard and the mouse don't reach it. */
interface Going {
  /** Folders that closed, whose contents are still there. */
  folders: Set<string>
  /** Entries that were hidden. */
  rows: Set<string>
}
type State = { tree: Tree; expanded: Set<string>; root: string }

const nothing: Going = { folders: new Set(), rows: new Set() }
// More rows that come or go in different places at once than this don't move.
const most = 80

function whatGoes(going: Going, before: State, { tree, expanded }: State): Going {
  const folders = new Set<string>()
  for (const id of [...going.folders, ...before.expanded])
    if (!expanded.has(id) && tree.byId.has(id)) folders.add(id)
  const rows = new Set<string>()
  if (before.tree !== tree || going.rows.size)
    for (const id of tree.hidden.keys())
      if (!hasRow(tree, { id }) && (going.rows.has(id) || hasRow(before.tree, { id }))) rows.add(id)
  return folders.size || rows.size ? { folders, rows } : nothing
}

const moving = new WeakMap<Element, { comes: boolean; motion: Animation }>()

/** Lets a row, or all that is in a folder, grow from nothing or shrink to it. */
function fold(element: HTMLElement, comes: boolean) {
  const before = moving.get(element)
  if (before?.motion.playState === 'running' && before.comes === comes) return
  const now = before?.motion.playState === 'running' ? element.getBoundingClientRect().height : undefined
  before?.motion.cancel()
  const full = element.offsetHeight
  if (!full) return
  const margin = parseFloat(getComputedStyle(element).marginBottom)
  const at = (height: number) => ({
    height: `${height}px`,
    minHeight: 0,
    marginBottom: `${(margin * height) / full}px`,
    opacity: height / full,
  })
  element.style.overflow = 'clip'
  const motion = element.animate([at(now ?? (comes ? 0 : full)), at(comes ? full : 0)], {
    ...timing,
    // It is taken away a moment later.
    fill: comes ? 'none' : 'forwards',
  })
  motion.onfinish = () => comes && element.style.removeProperty('overflow')
  moving.set(element, { comes, motion })
}

/**
 * Lets the tree open and close its folders in motion, and the same for entries that are hidden or
 * show again. The tree itself changes at once: what goes is only drawn a moment longer. The
 * elements with the contents of a folder have its ID as `data-folder`.
 *
 * Call it after the effects that scroll the tree. When they moved it, as `scrolled` tells, all
 * is at another place already, and folding would only blur where that is.
 */
export function useFolding(
  root: RefObject<HTMLElement | null>,
  tree: Tree,
  expanded: Set<string>,
  scrolled: RefObject<boolean>,
  scope = '',
) {
  const [last, setLast] = useState<State>({ tree, expanded, root: scope })
  const [going, setGoing] = useState(nothing)
  if (last.tree !== tree || last.expanded !== expanded || last.root !== scope) {
    setLast({ tree, expanded, root: scope })
    if (last.root !== scope || isStill()) setGoing(nothing)
    else setGoing(whatGoes(going, last, { tree, expanded, root: scope }))
  }

  // The folders around the open note open while the app starts, before anyone sees the tree.
  const seen = useRef(false)
  const empty = !tree.byId.size
  useEffect(() => {
    if (empty) return
    const frame = requestAnimationFrame(() => (seen.current = true))
    return () => cancelAnimationFrame(frame)
  }, [empty])

  const drawn = useRef<State>(last)
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = { tree, expanded, root: scope }
    const jumped = scrolled.current
    scrolled.current = false
    if (
      before.root !== scope ||
      (before.tree === tree && before.expanded === expanded) ||
      !seen.current ||
      jumped ||
      isStill()
    )
      return
    const comes = (id: string) =>
      hasRow(tree, { id }) && before.tree.byId.has(id) && !hasRow(before.tree, { id })
    const parts = new Map<HTMLElement, boolean>()
    // What is in a folder that moves comes along with it.
    const carried = new Set<Element | null>()
    for (const element of root.current!.querySelectorAll<HTMLElement>('[data-entry], [data-folder]')) {
      const { entry, folder } = element.dataset
      const id = (entry ?? folder)!
      const goes = going.rows.has(id) || (!!folder && going.folders.has(id))
      if (carried.has(element.parentElement)) carried.add(element)
      else if (goes || comes(id) || (folder && !before.expanded.has(id))) {
        parts.set(element, !goes)
        carried.add(element)
      }
    }
    if (parts.size <= most) for (const [element, coming] of parts) fold(element, coming)
  }, [root, tree, expanded, going, scrolled, scope])

  useEffect(() => {
    if (going === nothing) return
    const timer = setTimeout(() => setGoing(nothing), timing.duration)
    return () => clearTimeout(timer)
  }, [going])
  return going
}
