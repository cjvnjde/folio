import { memo, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight, FileText } from 'lucide-react'
import type { Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import { readStored, store } from '../lib/storage'
import type { Vault } from '../sync/types'
import { indent } from '../ui/indent'
import { standalone } from '../vault/projects'
import { isStill, timing } from '../ui/motion'
import type { Tree } from './tree'

/** A few notes above the tree, hidden at first. The browser keeps under the key whether they are shown. */
export const Recent = memo(function Recent({
  notes,
  active,
  tree,
  vault,
  storageKey,
  onOpen,
}: {
  notes: Entry[]
  active: string
  tree: Tree
  vault: Pick<Vault, 'online' | 'assetURL'>
  storageKey: string
  onOpen: (id: string) => void
}) {
  const [open, setOpen] = useState(() => readStored(storageKey) === 'open')
  const list = useRef<HTMLUListElement>(null)
  useGlide(list, notes)
  if (!notes.length) return null
  return (
    <Collapsible.Root
      render={<section aria-label="Recent notes" />}
      className="fn-recent"
      open={open}
      onOpenChange={(show) => {
        setOpen(show)
        store(storageKey, show ? 'open' : null)
      }}
    >
      <h2>
        <Collapsible.Trigger>
          Recent
          <ChevronRight size={14} />
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel className="fn-recent-panel">
        <ul ref={list}>
          {notes.map((entry) => {
            const { title, icon } = standalone(entry)
            return (
              <li key={entry.id} data-id={entry.id}>
                <button
                  className="fn-item"
                  style={indent(1)}
                  title={entry.path}
                  aria-current={entry.id === active ? 'page' : undefined}
                  onClick={() => onOpen(entry.id)}
                >
                  <span className="fn-glyph" aria-hidden="true">
                    {pageImage(tree.paths, entry, vault) || icon || <FileText size={16} />}
                  </span>
                  <span className="fn-label">{title}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
})

// Rows slide to their new places when the order changes, and new ones fade in.
function useGlide(list: RefObject<HTMLElement | null>, items: unknown) {
  const places = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const before = places.current
    places.current = new Map()
    const still = !before.size || isStill()
    for (const row of list.current?.querySelectorAll<HTMLElement>('[data-id]') ?? []) {
      const id = row.dataset.id!
      const from = before.get(id)
      places.current.set(id, row.offsetTop)
      if (still || from === row.offsetTop) continue
      row.animate(
        from === undefined ? { opacity: [0, 1] } : { translate: [`0 ${from - row.offsetTop}px`, '0 0'] },
        { ...timing, duration: 160 },
      )
    }
  }, [list, items])
}
