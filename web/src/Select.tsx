import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent } from 'react'
import { Select as Base } from '@base-ui/react/select'
import { Check, ChevronDown } from 'lucide-react'
import { BackCloses } from './BackCloses'

type Option<T> = T | { value: T; label: string }

interface Props<T> extends Omit<ComponentPropsWithoutRef<'button'>, 'value' | 'onChange' | 'type'> {
  value: T
  options: readonly Option<T>[]
  onChange: (value: T) => void
  // Shown while the value isn't one of the options.
  placeholder?: string
}

// Every list of choices in the app. The native one can't follow Folio's theme.
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  placeholder,
  className,
  ...props
}: Props<T>) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // A modal dialog covers the rest of the page, and the properties table saves
  // when focus leaves it, so their lists open inside them.
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setHost(trigger.current!.closest<HTMLElement>('dialog, .folio-properties')), [])
  const items = options.map((option) =>
    typeof option === 'object' ? option : { value: option, label: String(option) },
  )
  const known = items.some((item) => item.value === value)
  // Escape closes the list, not the dialog around it.
  function key(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
  }
  return (
    <Base.Root
      items={items}
      value={known ? value : null}
      onValueChange={(next) => next !== null && onChange(next)}
      open={open}
      onOpenChange={setOpen}
    >
      <Base.Trigger
        {...props}
        className={'select' + (className ? ' ' + className : '')}
        ref={trigger}
        onKeyDown={key}
      >
        <Base.Value placeholder={placeholder} className={known ? undefined : 'muted'} />
        <Base.Icon>
          <ChevronDown size={15} />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal container={host ?? undefined} className="contents">
        <Base.Positioner
          className="z-50"
          positionMethod="fixed"
          alignItemWithTrigger={false}
          align="end"
          sideOffset={5}
          collisionPadding={8}
        >
          <Base.Popup className="menu select-menu" finalFocus={trigger} onKeyDown={key}>
            {items.map((item) => (
              <Base.Item key={item.value} value={item.value}>
                <Base.ItemText>{item.label}</Base.ItemText>
                <Base.ItemIndicator>
                  <Check size={15} />
                </Base.ItemIndicator>
              </Base.Item>
            ))}
            {open && <BackCloses />}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  )
}
