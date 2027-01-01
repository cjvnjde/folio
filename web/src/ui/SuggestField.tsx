import { useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from 'react'
import { Autocomplete } from '@base-ui/react/autocomplete'
import type { BaseUIEvent } from '@base-ui/react/types'
import { folded } from '../lib/text'
import { BackCloses } from './BackCloses'
import { forInputMethod } from './inputMethod'
import { useMenuHost } from './useMenuHost'

// Whoever looks for something else types another letter.
const SHOWN = 30

interface Props<T> extends Omit<
  ComponentPropsWithoutRef<'input'>,
  'value' | 'onChange' | 'onFocus' | 'onKeyDown' | 'children'
> {
  value: string
  onChange: (value: string) => void
  /** What fits the text, the best first, or everything before something is typed. */
  find: (typed: string) => T[]
  /** Gets what was typed as well, or nothing if the arrow keys opened the list. */
  onChoose: (option: T, typed: string) => void
  /** Marks the best one, so that Enter takes it. */
  best?: boolean
  /** Shows everything at a click, and at once if the field is empty. */
  eager?: boolean
  /** Shows a long text in several lines. */
  wraps?: boolean
  /** Whether it shows as pale, such as a file that the owner hid. */
  isHidden?: (option: T) => boolean
  /** How one looks. */
  children?: (option: T) => ReactNode
}

/** Those with the typed text in them, which can still get longer. The ones that start with it come first. */
export function containing(options: string[], typed: string) {
  const query = folded(typed.trim())
  const at = (option: string) => folded(option).indexOf(query)
  return options
    .filter((option) => at(option) >= 0 && folded(option) !== query)
    .sort((a, b) => Number(at(a) > 0) - Number(at(b) > 0))
}

/** A text field that offers what is already there. Something new can be typed as well. */
export function SuggestField<T extends string | { id: string }>({
  value,
  onChange,
  find,
  onChoose,
  best,
  eager,
  wraps,
  isHidden,
  children = String,
  ...props
}: Props<T>) {
  const field = useRef<HTMLInputElement>(null)
  const host = useMenuHost(field)
  const [open, setOpen] = useState(false)
  // Empty until something is typed. The text from before doesn't hide the others.
  const [typed, setTyped] = useState('')
  const found = open ? find(typed).slice(0, SHOWN) : []
  const shown = found.length > 0
  // The list keeps its content while it fades.
  const options = useRef(found)
  if (shown) options.current = found
  // Escape closes the list, and nothing around it. It would also empty the field.
  function key(event: BaseUIEvent<KeyboardEvent>) {
    if (event.key !== 'Escape') return
    event.preventBaseUIHandler()
    if (!shown || forInputMethod(event)) return
    event.preventDefault()
    event.stopPropagation()
    setOpen(false)
  }
  return (
    <Autocomplete.Root
      items={options.current}
      filter={null}
      itemToStringValue={(option: T) => (typeof option === 'string' ? option : option.id)}
      autoHighlight={best}
      openOnInputClick={eager}
      value={value}
      onValueChange={(text, { reason }) => {
        // An option goes to onChoose.
        if (reason !== 'input-change') return
        setTyped(text)
        onChange(text)
      }}
      open={shown}
      onOpenChange={setOpen}
    >
      <Autocomplete.Input
        autoComplete="off"
        spellCheck={false}
        {...props}
        ref={field}
        render={wraps ? <textarea rows={1} /> : undefined}
        onFocus={() => {
          setTyped('')
          if (eager && !value) setOpen(true)
        }}
        onKeyDown={key}
      />
      <Autocomplete.Portal container={host} className="contents">
        <Autocomplete.Positioner
          className="z-50"
          positionMethod="fixed"
          align="start"
          sideOffset={5}
          collisionPadding={8}
        >
          <Autocomplete.Popup
            className="menu suggestions"
            onKeyDown={key}
            // Its scrollbar would take the focus.
            onMouseDown={(event) => event.preventDefault()}
          >
            <Autocomplete.List>
              {(option: T) => (
                <Autocomplete.Item
                  key={typeof option === 'string' ? option : option.id}
                  value={option}
                  className={isHidden?.(option) ? 'file-hidden' : undefined}
                  onClick={() => {
                    setTyped('')
                    onChoose(option, typed)
                  }}
                >
                  {children(option)}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
            {shown && <BackCloses />}
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  )
}
