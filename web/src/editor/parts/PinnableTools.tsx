import { useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { readStoredJSON, store } from '../../lib/storage'
import { useHold } from '../../ui/useHold'
import { glide } from './glide'

export interface Tool {
  id: string
  label: string
  title?: string
  icon: ReactNode
  pressed?: boolean
  /** It stays a button, because a tap on a disabled one would take the focus from the text. */
  unavailable?: boolean
  use: () => void
}

// Leaves room for the others on a small phone.
const MOST = 3

function readPins(key: string): string[] {
  const stored = readStoredJSON(key)
  return Array.isArray(stored) ? stored : []
}

/**
 * Tools in a row that scrolls. Holding one pins it to the right end, where it stays in
 * reach, and holding it there puts it back. This browser keeps the pins under the key.
 */
export function PinnableTools({ groups, storageKey }: { groups: Tool[][]; storageKey: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [pins, setPins] = useState(() => readPins(storageKey))
  const hold = useHold((target) => {
    const id = target.closest<HTMLElement>('button')?.dataset.glide
    if (!id) return
    // The one that was pinned first makes room for a new one.
    const next = pins.includes(id) ? pins.filter((pin) => pin !== id) : [...pins, id].slice(-MOST)
    store(storageKey, next.length ? JSON.stringify(next) : null)
    glide(box.current!, () => flushSync(() => setPins(next)))
  })
  const tools = groups.flat()
  const pinned = pins.flatMap((pin) => tools.find(({ id }) => id === pin) ?? [])
  const button = ({ id, label, title = label, icon, pressed, unavailable, use }: Tool) => (
    <button
      key={id}
      className="icon"
      data-glide={id}
      aria-label={label}
      title={title}
      aria-pressed={pressed}
      aria-disabled={unavailable}
      onClick={unavailable ? undefined : use}
    >
      {icon}
    </button>
  )
  return (
    <div className="typing-row row" ref={box} {...hold}>
      <div className="typing-list row">
        {groups
          .map((group) => group.filter((tool) => !pinned.includes(tool)))
          .filter((group) => group.length)
          .flatMap((group, index) => [
            index > 0 && <span key="between" className="ai-divider" data-glide="between" />,
            ...group.map(button),
          ])}
      </div>
      {pinned.length > 0 && (
        <>
          <span className="ai-divider" data-glide="divider" />
          <div className="typing-pins row" role="group" aria-label="Pinned">
            {pinned.map(button)}
          </div>
        </>
      )}
    </div>
  )
}
