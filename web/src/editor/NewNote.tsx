import { useState } from 'react'
import { Plus } from 'lucide-react'

/** A button that becomes a field for the name of a new note. Several can follow each other. */
export function NewNote({
  where,
  add,
}: {
  /** The place of the note, for screen readers: “in Done”. */
  where: string
  /** Creates the note and tells whether that worked. */
  add: (name: string) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  if (!open)
    return (
      <button
        type="button"
        className="view-new"
        aria-label={`New note ${where}`}
        onClick={() => setOpen(true)}
      >
        <Plus /> New note
      </button>
    )
  return (
    <input
      autoFocus
      className="view-new-name"
      aria-label={`Name of the new note ${where}`}
      placeholder="Name"
      autoComplete="off"
      onBlur={(event) => !event.currentTarget.value.trim() && setOpen(false)}
      onKeyDown={async (event) => {
        const { currentTarget: field, key } = event
        if (key === 'Escape') setOpen(false)
        else if (key !== 'Enter' || event.nativeEvent.isComposing || !field.value.trim()) return
        else if (await add(field.value)) field.value = ''
        event.preventDefault()
        event.stopPropagation()
      }}
    />
  )
}
