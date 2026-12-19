import { useEffect, useRef, useState, type RefObject } from 'react'
import { Plus, X } from 'lucide-react'
import { Modal } from './Dialogs'
import { properties, propertyPatches, type Field } from './properties'
import type { EditorHandle } from './types'

const blank = (): Field => ({ name: '', type: 'Text', value: '' })

export default function PropertiesDialog({
  editor,
  close,
}: {
  editor: RefObject<EditorHandle | null>
  close: () => void
}) {
  const [base] = useState(() => editor.current!.getText())
  const [header] = useState(() => properties(base))
  const [fields, set] = useState<Field[]>(() => (header.fields.length ? [...header.fields] : [blank()]))
  const [error, fail] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const focusNew = useRef(!header.fields.length)
  useEffect(() => {
    if (focusNew.current) {
      form.current?.querySelector<HTMLInputElement>('.property-row:last-of-type input')?.focus()
      focusNew.current = false
    } else if (fields.length === header.fields.length && fields.length) {
      form.current?.querySelector<HTMLInputElement>('[aria-label="Property value"]')?.focus()
    }
  }, [fields.length, header])
  function update(index: number, value: Partial<Field>) {
    set(fields.map((f, i) => (i === index ? { ...f, ...value } : f)))
  }
  function save() {
    try {
      const patches = propertyPatches(base, fields)
      if (patches.length && (editor.current?.getText() !== base || !editor.current.apply(base, patches)))
        throw new Error('The note changed. Reopen properties and try again.')
      close()
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <Modal title="Properties" close={close}>
      {header.error ? (
        <p role="alert">{header.error}</p>
      ) : (
        <form
          ref={form}
          className="note-fields"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          {fields.map((field, i) => (
            <div className="property-row" key={i}>
              <input
                aria-label="Property name"
                placeholder="Name"
                value={field.name}
                readOnly={'start' in field}
                onChange={(e) =>
                  update(i, {
                    name: e.target.value,
                    ...(e.target.value === 'tags' && !field.value ? { type: 'List' } : {}),
                  })
                }
              />
              <select
                aria-label="Property type"
                value={field.type}
                onChange={(e) => update(i, { type: e.target.value as Field['type'] })}
              >
                {['Text', 'List', 'Date', 'Number', 'Checkbox'].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              {field.type === 'Checkbox' ? (
                <input
                  type="checkbox"
                  aria-label="Property value"
                  checked={field.value === 'true'}
                  onChange={(e) => update(i, { value: String(e.target.checked) })}
                />
              ) : (
                <input
                  aria-label="Property value"
                  placeholder={field.type === 'List' ? 'One, two' : 'Value'}
                  type={field.type === 'Date' ? 'date' : field.type === 'Number' ? 'number' : 'text'}
                  step="any"
                  value={field.value}
                  onChange={(e) => update(i, { value: e.target.value })}
                />
              )}
              <button
                type="button"
                className="icon"
                title="Remove property"
                onClick={() => set(fields.filter((_, j) => i !== j))}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="add-field"
            onClick={() => {
              focusNew.current = true
              set([...fields, blank()])
            }}
          >
            <Plus size={15} /> Add property
          </button>
          {header.keys.size > header.fields.length && (
            <p>Additional YAML fields are editable in Source mode.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="primary">
              Save properties
            </button>
          </footer>
        </form>
      )}
    </Modal>
  )
}
