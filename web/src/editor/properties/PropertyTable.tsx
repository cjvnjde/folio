import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, Plus, X } from 'lucide-react'
import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import {
  bodyStart,
  properties,
  propertyPatches,
  type Field,
  type PropertyType,
} from '../../markdown/properties'
import { forInputMethod } from '../../ui/inputMethod'
import { Select } from '../../ui/Select'
import { SuggestField } from '../../ui/SuggestField'
import { dateLabel } from '../../vault/dates'
import { buffer, exact, Snapshots } from '../text/buffer'
import { workspace } from '../text/presentation'
import { instructions, namesAtEnd } from '../marks/serverNames'
import { useOtherProperties, withValue } from './otherProperties'
import { blankRow, fits, mergeRows, rowsFor } from './propertyRows'
import { ServerMarks } from './ServerMarks'
import { errorMessage } from '../../lib/errors'
import { onLeave } from '../../lib/leaving'
import { useAppState } from '../../sync/useAppState'
import { render, unmount } from '../parts/reactWidget'

type Header = ReturnType<typeof properties>
const types: PropertyType[] = ['Text', 'List', 'Date', 'Number', 'Checkbox']

// "Add properties" shows an empty table before the note has a YAML header.
export const drafting = StateEffect.define<boolean>()
export const propertyDraft = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(drafting)) value = effect.value
    return value
  },
  provide: (field) =>
    EditorView.decorations.from(field, (on) =>
      on
        ? Decoration.set(
            Decoration.widget({ widget: new PropertyTable('', null), block: true, side: -1 }).range(0),
          )
        : Decoration.none,
    ),
})

// A save can replace the table, as when the draft becomes the header's own. The
// caret goes back into the same input of the new one.
const lastInput = new WeakMap<EditorView, { row: string; part: string; at: number }>()
const remember = (view: EditorView, row: string, part: string) =>
  lastInput.set(view, { row, part, at: Date.now() })
function recall(view: EditorView) {
  const input = lastInput.get(view)
  lastInput.delete(view)
  if (input && Date.now() - input.at < 1000) return `[data-row="${input.row}"][data-part="${input.part}"]`
}

function save(view: EditorView, fields: Field[]) {
  const source = view.state.field(buffer)
  try {
    const change = new Snapshots().prepare(source.text, propertyPatches(source.text, fields), source)
    if (!change) return ''
    const active = document.activeElement as HTMLElement | null
    if (active?.dataset.part && view.dom.contains(active))
      remember(view, active.dataset.row!, active.dataset.part)
    view.dispatch({
      changes: change.edits,
      effects: [exact.of(change.source), drafting.of(false)],
      annotations: isolateHistory.of('full'),
      userEvent: 'input.properties',
    })
    return ''
  } catch (error) {
    return errorMessage(error)
  }
}

// Collapsed until the owner opens a table; the choice applies to every note. One that is being
// added shows in any case.
function useOpen(draft = false) {
  const [added, close] = useState(draft)
  const [kept, keep] = useAppState('properties', (kept) => kept === true)
  const open = added || kept
  function toggle() {
    close(false)
    keep(!open)
  }
  return { open, toggle }
}

function Toggle({ open, toggle, names }: ReturnType<typeof useOpen> & { names: string[] }) {
  return (
    <button type="button" className="properties-toggle" aria-expanded={open} onClick={toggle}>
      <ChevronRight size={15} aria-hidden="true" />
      Properties
      {!open && names.length > 0 && <span className="properties-names">{names.join(' · ')}</span>}
    </button>
  )
}

// The properties of an older version, which can't be edited.
export function PropertyList({ text }: { text: string }) {
  const start = useMemo(() => bodyStart(text), [text])
  const { fields, keys, error } = useMemo(() => properties(text), [text])
  const { open, toggle } = useOpen()
  if (!start) return null
  if (error) return <pre>{text.slice(0, start)}</pre>
  if (!keys.size) return null
  return (
    <div className="folio-properties">
      <Toggle open={open} toggle={toggle} names={fields.map((field) => field.name)} />
      {open && (
        <dl className="properties-body">
          {fields.map(({ name, type, value }) => (
            <div className="property-row" key={name}>
              <dt>{name}</dt>
              <dd>{type}</dd>
              <dd data-part="value">
                {type === 'Checkbox' ? (
                  <input type="checkbox" aria-label={name} checked={value === 'true'} disabled />
                ) : (
                  dateLabel(value)
                )}
              </dd>
            </div>
          ))}
          {keys.size > fields.length && <p>Other YAML fields are shown in Source.</p>}
        </dl>
      )}
    </div>
  )
}

function Table({ header, view }: { header: Header | null; view: EditorView }) {
  const draft = !header
  const stored = header?.fields ?? []
  const reset = () => (draft ? [blankRow()] : rowsFor(stored))
  const [rows, setRows] = useState(reset)
  const [shown, setShown] = useState(header)
  const { open, toggle } = useOpen(draft)
  const [error, setError] = useState('')
  const others = useOtherProperties(view)
  const servers = view.state.facet(workspace)?.props().servers
  const box = useRef<HTMLDivElement>(null)
  if (header !== shown) {
    setShown(header)
    setRows(mergeRows(shown?.fields ?? [], stored, rows))
  }
  const focusInput = useEffectEvent(() => {
    const input = recall(view) ?? (draft && '[data-part="name"]')
    if (input) box.current?.querySelector<HTMLElement>(input)?.focus()
  })
  const saveTyped = useEffectEvent(() => commit())
  useEffect(() => {
    focusInput()
    const resize = new ResizeObserver(() => view.requestMeasure())
    resize.observe(box.current!)
    const left = new AbortController()
    onLeave(() => box.current?.contains(document.activeElement) && saveTyped(), left.signal)
    return () => {
      resize.disconnect()
      left.abort()
    }
  }, [view])
  function commit(next = rows) {
    setError(save(view, next))
  }
  function change(index: number, value: Partial<Field>, now = false) {
    const next = rows.map((row, i) => (i === index ? { ...row, ...value } : row))
    setRows(next)
    if (now) commit(next)
  }
  const focus = (row: number, part: string) =>
    box.current?.querySelector<HTMLElement>(`[data-row="${row}"][data-part="${part}"]`)?.focus()
  function enter(event: FocusEvent) {
    if (!box.current?.contains(event.relatedTarget)) others.read()
  }
  function leave(event: FocusEvent) {
    if (box.current?.contains(event.relatedTarget)) return
    others.stop()
    commit()
    if (draft && !rows.some((row) => row.name.trim())) view.dispatch({ effects: drafting.of(false) })
  }
  function key(event: KeyboardEvent) {
    if (forInputMethod(event)) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      event.preventDefault()
      // Before the focus leaves, which saves the rows.
      flushSync(() => setRows(reset()))
      setError('')
      if (draft) view.dispatch({ effects: drafting.of(false) })
      view.focus()
    } else if (event.key === 'Enter' && !event.shiftKey && target.matches('input, textarea')) {
      event.preventDefault()
      // Enter on a name moves to its value; on a value it saves the table.
      if (target.dataset.part === 'name') focus(Number(target.dataset.row), 'value')
      else commit()
    }
  }
  const named = ({ name }: Field, text: string) =>
    name.trim() === instructions ? namesAtEnd(text, servers) : undefined
  function valueField(row: Field, i: number) {
    const field = (
      <SuggestField
        key={row.type}
        type={row.type === 'List' ? 'text' : undefined}
        wraps={row.type === 'Text'}
        aria-label="Property value"
        placeholder={row.type === 'List' ? 'One, two' : 'Empty'}
        data-row={i}
        data-part="value"
        eager
        best={!!named(row, row.value)?.names.length}
        value={row.value}
        onChange={(value) => change(i, { value })}
        find={(typed) => named(row, typed)?.names ?? others.values(row, typed)}
        onChoose={(value, typed) => {
          const text = named(row, typed)?.withName(value)
          // The text goes on after a name, so it is saved later.
          if (text !== undefined) change(i, { value: text })
          else change(i, { value: withValue(row, value, typed) }, !!row.name.trim())
        }}
      />
    )
    if (row.name.trim() !== instructions || row.type !== 'Text') return field
    return (
      <ServerMarks text={row.value} servers={servers}>
        {field}
      </ServerMarks>
    )
  }
  const names = stored.map((field) => field.name)
  // Some have a value that only Source can change.
  const inSource = [...(header?.keys ?? [])].filter((name) => !names.includes(name))
  return (
    <div className="folio-properties" ref={box} onBlur={leave} onKeyDown={key}>
      <Toggle open={open} toggle={toggle} names={names} />
      {open && (
        <div className="properties-body" role="group" aria-label="Properties" onFocus={enter}>
          {rows.map((row, i) => (
            <div className="property-row" key={i}>
              <SuggestField
                type="text"
                aria-label="Property name"
                placeholder="Name"
                data-row={i}
                data-part="name"
                eager={!row.name}
                value={row.name}
                onChange={(name) => {
                  const typed =
                    !row.value && !row.was && (name === 'tags' || name === 'spelling' || name === 'servers')
                      ? { type: name === 'tags' ? ('List' as const) : others.typeOf(name) }
                      : {}
                  change(i, { name, ...typed })
                }}
                find={(typed) => others.names([...inSource, ...rows.map(({ name }) => name)], typed)}
                onChoose={(name) => {
                  // Its value can have another kind of field.
                  flushSync(() => change(i, { name, ...(!row.value && { type: others.typeOf(name) }) }))
                  focus(i, 'value')
                }}
              />
              <Select
                aria-label="Property type"
                data-row={i}
                data-part="type"
                value={row.type}
                options={types}
                onChange={(type) => {
                  const ready = !!row.name.trim() && fits({ ...row, type })
                  // The focus is still in the list of types.
                  if (ready) remember(view, String(i), 'type')
                  change(i, { type }, ready)
                }}
              />
              {row.type === 'Checkbox' ? (
                <input
                  type="checkbox"
                  aria-label="Property value"
                  data-row={i}
                  data-part="value"
                  checked={row.value === 'true'}
                  onChange={(e) => change(i, { value: String(e.target.checked) }, !!row.name.trim())}
                />
              ) : row.type === 'Date' || row.type === 'Number' ? (
                <input
                  aria-label="Property value"
                  placeholder="Empty"
                  type={row.type === 'Date' ? 'date' : 'number'}
                  step="any"
                  data-row={i}
                  data-part="value"
                  value={row.value}
                  onChange={(e) => change(i, { value: e.target.value })}
                />
              ) : (
                valueField(row, i)
              )}
              <button
                type="button"
                className="icon"
                title="Delete property"
                aria-label="Delete property"
                onClick={() => {
                  const next = rows.filter((_, j) => j !== i)
                  setRows(next)
                  if (row.was) commit(next)
                }}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="add-field"
            onClick={() => {
              setRows([...rows, blankRow()])
              requestAnimationFrame(() => focus(rows.length, 'name'))
            }}
          >
            <Plus size={15} /> Add property
          </button>
          {header && header.keys.size > header.fields.length && (
            <p>Other YAML fields are editable in Source mode.</p>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  )
}

// A note's YAML header as an editable table. CodeMirror reuses the DOM as the
// header changes, so an input keeps focus while its edit is saved.
export class PropertyTable extends WidgetType {
  constructor(
    readonly raw: string,
    readonly header: Header | null,
  ) {
    super()
  }
  override eq(other: PropertyTable) {
    return other.raw === this.raw && !other.header === !this.header
  }
  toDOM(view: EditorView) {
    const host = document.createElement('div')
    host.className = 'folio-properties-host'
    host.contentEditable = 'false'
    render(host, <Table header={this.header} view={view} />)
    return host
  }
  override updateDOM(host: HTMLElement, view: EditorView) {
    if (!this.header) return false
    render(host, <Table header={this.header} view={view} />)
    return true
  }
  override destroy(host: HTMLElement) {
    unmount(host)
  }
  override get estimatedHeight() {
    return 36
  }
}
