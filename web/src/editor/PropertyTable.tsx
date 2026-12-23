import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ChevronRight, Plus, X } from 'lucide-react'
import { isolateHistory } from '@codemirror/commands'
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { bodyStart, properties, propertyPatches, type Field, type PropertyType } from '../markdown/properties'
import { Select } from '../ui/Select'
import { buffer, exact, Snapshots } from './buffer'
import { errorMessage } from '../lib/errors'

type Header = ReturnType<typeof properties>
const types: PropertyType[] = ['Text', 'List', 'Date', 'Number', 'Checkbox']
// Collapsed until the user opens a table; the choice applies to every note.
const OPEN = 'folio.properties.open'
const blank = (): Field => ({ name: '', type: 'Text', value: '' })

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

// The first save replaces the draft with the header's own table. Put the
// caret back into the same input of the new table.
let restore: { row: string; part: string; at: number } | null = null

function save(view: EditorView, fields: Field[]) {
  const source = view.state.field(buffer)
  try {
    const change = new Snapshots().prepare(source.text, propertyPatches(source.text, fields), source)
    if (!change) return ''
    const active = document.activeElement as HTMLElement | null
    if (active?.dataset.part && view.dom.contains(active))
      restore = { row: active.dataset.row!, part: active.dataset.part, at: Date.now() }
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

function useOpen(draft = false) {
  const [open, setOpen] = useState(() => draft || localStorage.getItem(OPEN) === '1')
  function toggle() {
    localStorage.setItem(OPEN, open ? '0' : '1')
    setOpen(!open)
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
                ) : type === 'Date' ? (
                  new Date(value + 'T00:00').toLocaleDateString()
                ) : (
                  value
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
  const fromFile = (): Field[] => stored.map(({ name, type, value }) => ({ name, type, value, was: name }))
  const [rows, setRows] = useState<Field[]>(() => (draft ? [blank()] : fromFile()))
  const { open, toggle } = useOpen(draft)
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // Follow the file; keep rows the user is still adding.
  useEffect(() => {
    if (header)
      setRows((current) => [...fromFile(), ...current.filter((row) => !row.was && !row.name.trim())])
  }, [header])
  useEffect(() => {
    const target =
      restore && Date.now() - restore.at < 1000
        ? `[data-row="${restore.row}"][data-part="${restore.part}"]`
        : draft
          ? '[data-part="name"]'
          : null
    restore = null
    if (target) box.current?.querySelector<HTMLElement>(target)?.focus()
  }, [])
  function commit(next = rows) {
    setError(save(view, next))
  }
  function change(index: number, value: Partial<Field>, now = false) {
    const next = rows.map((row, i) => (i === index ? { ...row, ...value } : row))
    setRows(next)
    if (now) commit(next)
  }
  function leave(event: FocusEvent) {
    if (box.current?.contains(event.relatedTarget as Node | null)) return
    commit()
    if (draft && !rows.some((row) => row.name.trim())) view.dispatch({ effects: drafting.of(false) })
  }
  function key(event: KeyboardEvent) {
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      event.preventDefault()
      setRows(draft ? [blank()] : fromFile())
      setError('')
      if (draft) view.dispatch({ effects: drafting.of(false) })
      view.focus()
    } else if (
      event.key === 'Enter' &&
      target instanceof HTMLInputElement &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault()
      // Enter on a name moves to its value; on a value it saves the table.
      if (target.dataset.part === 'name')
        box.current
          ?.querySelector<HTMLElement>(`[data-row="${target.dataset.row}"][data-part="value"]`)
          ?.focus()
      else commit()
    }
  }
  const names = stored.map((field) => field.name)
  return (
    <div className="folio-properties" ref={box} onBlur={leave} onKeyDown={key}>
      <Toggle open={open} toggle={toggle} names={names} />
      {open && (
        <div className="properties-body" role="group" aria-label="Properties">
          {rows.map((row, i) => (
            <div className="property-row" key={i}>
              <input
                aria-label="Property name"
                placeholder="Name"
                data-row={i}
                data-part="name"
                value={row.name}
                onChange={(e) =>
                  change(i, {
                    name: e.target.value,
                    ...(e.target.value === 'tags' && !row.value && !row.was ? { type: 'List' } : {}),
                  })
                }
              />
              <Select
                aria-label="Property type"
                data-row={i}
                data-part="type"
                value={row.type}
                options={types}
                onChange={(type) => {
                  // The focus is still in the list of types.
                  restore = { row: String(i), part: 'type', at: Date.now() }
                  change(i, { type }, !!row.name.trim())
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
              ) : (
                <input
                  aria-label="Property value"
                  placeholder={row.type === 'List' ? 'One, two' : 'Empty'}
                  type={row.type === 'Date' ? 'date' : row.type === 'Number' ? 'number' : 'text'}
                  step="any"
                  data-row={i}
                  data-part="value"
                  value={row.value}
                  onChange={(e) => change(i, { value: e.target.value })}
                />
              )}
              <button
                type="button"
                className="icon"
                title="Remove property"
                aria-label="Remove property"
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
              setRows([...rows, blank()])
              requestAnimationFrame(() =>
                box.current
                  ?.querySelector<HTMLElement>(`[data-row="${rows.length}"][data-part="name"]`)
                  ?.focus(),
              )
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

const roots = new WeakMap<HTMLElement, { root: Root; resize: ResizeObserver }>()
// A note's YAML header as an editable table. CodeMirror reuses the DOM as the
// header changes, so an input keeps focus while its edit is saved.
export class PropertyTable extends WidgetType {
  constructor(
    readonly raw: string,
    readonly header: Header | null,
  ) {
    super()
  }
  eq(other: PropertyTable) {
    return other.raw === this.raw && !other.header === !this.header
  }
  toDOM(view: EditorView) {
    const host = document.createElement('div')
    host.className = 'folio-properties-host'
    host.contentEditable = 'false'
    const root = createRoot(host)
    const resize = new ResizeObserver(() => view.requestMeasure())
    resize.observe(host)
    roots.set(host, { root, resize })
    root.render(<Table header={this.header} view={view} />)
    return host
  }
  updateDOM(host: HTMLElement, view: EditorView) {
    const mounted = roots.get(host)
    if (!mounted || !this.header) return false
    mounted.root.render(<Table header={this.header} view={view} />)
    return true
  }
  destroy(host: HTMLElement) {
    const mounted = roots.get(host)
    if (!mounted) return
    roots.delete(host)
    mounted.resize.disconnect()
    queueMicrotask(() => mounted.root.unmount())
  }
  get estimatedHeight() {
    return 36
  }
}
