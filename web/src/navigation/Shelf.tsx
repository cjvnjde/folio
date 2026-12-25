import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight } from 'lucide-react'
import { readStored, store } from '../lib/storage'
import { isStill, timing } from '../ui/motion'

/**
 * A few rows above the tree, each a list item with a `data-id`. The browser keeps under
 * the key whether they are hidden.
 */
export function Shelf({
  title,
  label,
  items,
  storageKey,
  className = '',
  children,
}: {
  title: string
  label: string
  /** What the rows are made of. They glide when it changes. */
  items: unknown
  storageKey: string
  className?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(() => readStored(storageKey) !== 'closed')
  const list = useRef<HTMLUListElement>(null)
  useGlide(list, items)
  return (
    <Collapsible.Root
      render={<section aria-label={label} />}
      className={'fn-recent ' + className}
      open={open}
      onOpenChange={(show) => {
        setOpen(show)
        store(storageKey, show ? null : 'closed')
      }}
    >
      <h2>
        <Collapsible.Trigger>
          {title}
          <ChevronRight size={14} />
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel className="fn-recent-panel">
        <ul ref={list}>{children}</ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}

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
