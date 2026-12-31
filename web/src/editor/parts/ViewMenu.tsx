import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check } from 'lucide-react'
import { PopoverPopup } from '../../ui/PopoverPopup'
import { folded } from '../../lib/text'
import { forInputMethod } from '../../ui/inputMethod'
import type { FilterValue } from '../views/viewSettings'

// The parts that the menus of a dynamic view, of its toolbar and of that of a chart are made of.

// What is chosen can leave the menu with the button that was pressed.
export const keepFocus = (element: Element) =>
  element.closest<HTMLElement>('.view-menu')?.focus({ preventScroll: true })

/** The arrow keys go from one choice to the next, as in other menus. */
export function arrowKeys(event: KeyboardEvent<HTMLElement>) {
  const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (!by || event.defaultPrevented) return
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-choice]')]
  const at = all.indexOf(document.activeElement as HTMLElement)
  event.preventDefault()
  all.at(at < 0 && by < 0 ? -1 : (at + by) % all.length)?.focus()
}

/** A menu of a toolbar, in its `Popover.Root`. */
export function Menu({ name, children }: { name: string; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null)
  return (
    <PopoverPopup
      ref={popup}
      label={name}
      className="menu view-menu"
      layer="folio-view-layer"
      sideOffset={9}
      // The first column would be the one to move.
      initialFocus={/^(?:Columns|Properties|Group)$/.test(name) ? popup : undefined}
      onKeyDown={arrowKeys}
    >
      {children}
    </PopoverPopup>
  )
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly (readonly [T, ReactNode])[]
  onChange: (value: T) => void
}) {
  return (
    <ToggleGroup
      className="view-segments"
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => next && onChange(next)}
    >
      {options.map(([one, name]) => (
        <Toggle key={one} value={one}>
          {name}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}

interface Item<T> {
  value: T
  label: string
  detail?: ReactNode
}

interface ItemsProps<T> {
  label: string
  items: Item<T>[]
  onPick: (value: T) => void
  /** The current choice. Without it, each item is something to do. */
  chosen?: (value: T) => boolean
  /** Whether there can be several choices. */
  multiple?: boolean
  icon?: ReactNode
  /** Shown at the end of an item that is something to do. */
  mark?: ReactNode
  /** Makes a value of any text, for a list that doesn't have all of them. */
  typed?: (text: string) => T
}

/** A list to choose from. A long one has a box to find something in it. */
export function Items<T extends FilterValue>({
  label,
  items,
  onPick,
  chosen,
  multiple,
  icon,
  mark,
  typed,
}: ItemsProps<T>) {
  const [text, setText] = useState('')
  const query = text.trim()
  const found = items.filter((item) => folded(item.label).includes(folded(query)))
  const exact = found.find((item) => folded(item.label) === folded(query))
  const other = typed && query && !exact ? { value: typed(query), label: `“${query}”` } : undefined
  const shown: Item<T>[] = other ? [...found, other] : found
  const first = exact ?? other ?? found[0]
  return (
    <>
      {(typed || items.length > 10) && (
        <input
          className="view-find"
          data-choice
          aria-label={label}
          placeholder={typed ? 'Find or type a value' : 'Find'}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || forInputMethod(event) || !query || !first) return
            // The next page would get the key as well.
            event.preventDefault()
            onPick(first.value)
          }}
        />
      )}
      <div role={chosen ? 'listbox' : 'group'} aria-label={label} aria-multiselectable={multiple}>
        {shown.map(({ value, label, detail }) => {
          const selected = chosen?.(value)
          return (
            <button
              key={typeof value + String(value)}
              type="button"
              className="view-item"
              data-choice
              role={chosen && 'option'}
              aria-selected={selected}
              onClick={(event) => {
                onPick(value)
                if (!chosen) keepFocus(event.currentTarget)
              }}
            >
              {icon}
              <span>{label}</span>
              {detail !== undefined && <small>{detail}</small>}
              {selected ? <Check className="is-chosen" /> : mark}
            </button>
          )
        })}
      </div>
    </>
  )
}
