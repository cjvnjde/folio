import { useId, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Check } from 'lucide-react'
import { folded } from '../../lib/text'
import type { Value } from '../../markdown/noteChanges'
import { BackCloses } from '../../ui/BackCloses'
import { forInputMethod } from '../../ui/inputMethod'
import { keyboardClosed } from '../../ui/typing'
import { arrowKeys } from '../parts/ViewMenu'
import { items, offered, typeFor, typeOf, type Summaries, type ViewRow } from './views'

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

  const known = offered(notes, name, type, tasks)
  const query = folded(text.trim())
  const all = [...new Set([...chosen, ...known])]
  // What was there already doesn't hide the other choices.
  const shown = typed || list ? all.filter((value) => folded(value).includes(query)) : all

  function toggle(value: string) {
    setChosen((before) =>
      before.includes(value) ? before.filter((one) => one !== value) : [...before, value],
    )
    // It was only to find this one.
    setText('')
  }
  function save(value = text) {
    // The browser gives no text for a number that is only half there.
    if (field.current?.validity.badInput) return onClose()
    const tidy = (value: string) => (list ? [...new Set(items(value))].join(', ') : value.trim())
    const next = tidy(list ? [...chosen, ...value.split(',').map((one) => one.trim())].join(', ') : value)
    // The note can have spaces around a text or an item twice. That is no change.
    onClose(next === tidy(before) ? undefined : { type: typeFor(notes, name, next, row), value: next })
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
              touch === 'touch' && keyboardClosed() && known.length ? false : field.current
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
                if (event.key !== 'Enter' || forInputMethod(event)) return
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
