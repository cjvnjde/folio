import { encodeValue, type Field } from '../../markdown/properties'

export const blankRow = (): Field => ({ name: '', type: 'Text', value: '' })

/** The rows for the properties in the file. Each one knows its name there. */
export const rowsFor = (fields: Field[]): Field[] =>
  fields.map(({ name, type, value }) => ({ name, type, value, was: name }))

/** Whether the value can be saved with this type and still has it when it is read again. */
export function fits({ type, value }: Field) {
  if (type === 'Date') return /^\d{4}-\d{2}-\d{2}$/.test(value)
  if (type === 'Number') return !!value.trim() && Number.isFinite(Number(value))
  return true
}

const saved = (row: Field, field: Field) =>
  row.name.trim() === field.name && fits(row) && encodeValue(row) === encodeValue(field)

/** Takes the new properties of the file, and keeps what has been typed but not saved yet. */
export function mergeRows(before: Field[], after: Field[], rows: Field[]) {
  const edited = rows.filter((row) => {
    const field = before.find(({ name }) => name === row.was)
    if (field && row.name === field.name && row.type === field.type && row.value === field.value) return false
    return !after.some((one) => saved(row, one))
  })
  const merged = rowsFor(after).map((row) => edited.find(({ was }) => was === row.was) ?? row)
  return [...merged, ...edited.filter((row) => !merged.includes(row))]
}
