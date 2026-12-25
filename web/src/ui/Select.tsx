import { useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent } from 'react'
import { Select as Base } from '@base-ui/react/select'
import { Check, ChevronDown } from 'lucide-react'
import { BackCloses } from './BackCloses'
import { useMenuHost } from './useMenuHost'

type Option<T> = T | { value: T; label: string }

interface ListProps<T> extends Omit<ComponentPropsWithoutRef<'button'>, 'value' | 'onChange' | 'type'> {
  options: readonly Option<T>[]
  // Shown while the value isn't one of the options.
  placeholder?: string
}
interface Props<T> extends ListProps<T> {
  value: T
  onChange: (value: T) => void
}
interface SeveralProps<T> extends ListProps<T> {
  value: readonly T[]
  onChange: (value: T[]) => void
}

// Every list of choices in the app. The native one can't follow Folio's theme.
export function Select<T extends string | number>({ value, onChange, ...props }: Props<T>) {
  return <List {...props} chosen={[value]} choose={(next) => next !== null && onChange(next as T)} />
}

/** The same for any number of choices. The list stays open for the next one. */
export function SelectSeveral<T extends string | number>({ value, onChange, ...props }: SeveralProps<T>) {
  return <List {...props} multiple chosen={value} choose={(next) => onChange(next as T[])} />
}

function List<T extends string | number>({
  chosen,
  options,
  choose,
  multiple = false,
  placeholder,
  className,
  ...props
}: ListProps<T> & {
  chosen: readonly T[]
  choose: (value: T | T[] | null) => void
  multiple?: boolean
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const host = useMenuHost(trigger)
  const items = options.map((option) =>
    typeof option === 'object' ? option : { value: option, label: String(option) },
  )
  const known = items.filter((item) => chosen.includes(item.value))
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
      multiple={multiple}
      value={multiple ? known.map((item) => item.value) : (known[0]?.value ?? null)}
      onValueChange={choose}
      open={open}
      onOpenChange={setOpen}
    >
      <Base.Trigger
        {...props}
        className={'select' + (className ? ' ' + className : '')}
        ref={trigger}
        onKeyDown={key}
      >
        <Base.Value className={known.length ? undefined : 'muted'}>
          {known.map((item) => item.label).join(', ') || placeholder}
        </Base.Value>
        <Base.Icon>
          <ChevronDown size={15} />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal container={host} className="contents">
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
