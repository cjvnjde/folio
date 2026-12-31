import { useRef, type ReactNode } from 'react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { useSlidingMark } from './useSlidingMark'
import './segments.css'

interface About {
  title?: string
  /** What a choice is called that shows only an icon. */
  'aria-label'?: string
}

/** A switch between a few choices that are all in sight. One of them is on. */
export function Segments<T extends string>({
  label,
  value,
  options,
  fits,
  onChange,
  onAgain,
}: {
  label: string
  value?: T
  options: readonly (readonly [value: T, name: ReactNode, about?: About])[]
  /** It is only as wide as its choices. */
  fits?: boolean
  onChange: (value: T) => void
  /** The choice that is on was pressed. */
  onAgain?: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  useSlidingMark(host, value)
  return (
    <ToggleGroup
      ref={host}
      className={fits ? 'segments is-fit' : 'segments'}
      aria-label={label}
      value={value === undefined ? [] : [value]}
      onValueChange={([next]) => (next ? onChange(next) : onAgain?.())}
    >
      {options.map(([one, name, about]) => (
        <Toggle key={one} value={one} data-choice {...about}>
          {name}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}
