import { useId, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Check } from 'lucide-react'
import type { Value } from '../markdown/noteChanges'
import type { PropertyType } from '../markdown/properties'
import { BackCloses } from '../ui/BackCloses'
import { keyboardClosed } from '../ui/typing'
import { arrowKeys } from './ViewMenu'
import { items, typeOf, valuesOf, type Summaries, type ViewRow } from './views'

// A long list of texts that are all different has nothing to choose from, and neither have
// numbers, unless they come back, such as those of a rating.
function useful(choices: ReturnType<typeof valuesOf>, type: PropertyType) {
  const used = choices.reduce((sum, { count }) => sum + count, 0)
  return (type !== 'Number' && choices.length <= 12) || choices.length <= used / 2
}

/** Changes one property of a note in the place of its cell, with a field for the kind of value. */
export function ValueEditor({
  row,
  name,
  cell,
  notes,
  tasks,
  onClose,
}: {
  row: ViewRow
  name: string
  cell: HTMLElement
  notes: Summaries
  tasks: boolean
  /** Gets the new value, or nothing if it stays. */
  onClose: (value?: Value) => void
}) {
  const type = typeOf(notes, name, row)
  const list = type === 'List'
  const before = (name === 'tags' ? row.summary.tags : row.data.get(name)) ?? ''
  const [text, setText] = useState(list ? '' : before)
  const [chosen, setChosen] = useState(() => (list ? items(before) : []))
  const [typed, setTyped] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const id = useId()

  const choices = type === 'Date' ? [] : valuesOf(notes, name, tasks).filter(({ value }) => value !== '')
  const offered = list || useful(choices, type) ? choices.map(({ value }) => String(value)) : []
  const query = text.trim().toLowerCase()
  const all = [...new Set([...chosen, ...offered])]
  // What was there already doesn't hide the other choices.
  const shown = typed || list ? all.filter((value) => value.toLowerCase().includes(query)) : all

  const toggle = (value: string) =>
    setChosen((before) =>
      before.includes(value) ? before.filter((one) => one !== value) : [...before, value],
    )
  function save(value = text) {
    // The browser gives no text for a number that is only half there.
    if (field.current?.validity.badInput) return onClose()
    const added = list ? items([...chosen, ...value.split(',').map((one) => one.trim())].join(', ')) : []
    const next = list ? [...new Set(added)].join(', ') : value.trim()
    onClose(next === before ? undefined : { type, value: next })
  }
  return (
    <Popover.Root
      open
      onOpenChange={(open, { reason }) => {
        if (open) return
        if (reason === 'escape-key') onClose()
        else save()
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          className="folio-view-layer"
          anchor={cell}
          align="start"
          // Over the cell, so that the text stays where it is.
          sideOffset={({ anchor }) => -anchor.height / 2 - 25}
          alignOffset={-4}
          collisionPadding={8}
          collisionAvoidance={{ side: 'shift', align: 'shift' }}
        >
          <Popover.Popup
            className="menu view-menu view-editor"
            aria-label={`Change ${name}`}
            initialFocus={(touch) =>
              touch === 'touch' && keyboardClosed() && offered.length ? false : field.current
            }
            finalFocus={() => cell}
            onKeyDown={arrowKeys}
          >
            <input
              ref={field}
              id={id}
              className="view-find"
              data-choice
              type={type === 'Date' ? 'date' : type === 'Number' ? 'number' : 'text'}
              step="any"
              aria-label={name}
              placeholder={list ? 'Find or add' : 'Empty'}
              autoComplete="off"
              autoCapitalize="off"
              value={text}
              onFocus={(event) => type !== 'Date' && event.currentTarget.select()}
              onChange={(event) => {
                setText(event.target.value)
                setTyped(true)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                if (!list || !text.trim()) return save()
                setChosen((before) =>
                  [...new Set([...before, ...text.split(',').map((one) => one.trim())])].filter(Boolean),
                )
                setText('')
              }}
            />
            {shown.length > 0 && (
              <div role="listbox" aria-label={name} aria-multiselectable={list || undefined}>
                {shown.map((value) => {
                  const selected = list ? chosen.includes(value) : value === before
                  return (
                    <button
                      key={value}
                      type="button"
                      className="view-item"
                      data-choice
                      role="option"
                      aria-selected={selected}
                      onClick={() => (list ? toggle(value) : save(value))}
                    >
                      <span>{value}</span>
                      {selected && <Check className="is-chosen" />}
                    </button>
                  )
                })}
              </div>
            )}
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
