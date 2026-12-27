import { useRef, useState } from 'react'

/** The most characters of a line and of its details. The server refuses more. */
const limits = { text: 300, details: 4000 }

export interface MemoryLine {
  /** Short, and known to the assistant in every chat. */
  text: string
  /** What doesn't fit into that. The assistant opens it when it needs it. */
  details?: string
}

/** A line of memory and its details, as one field. */
export function MemoryInputs({
  value: { text, details = '' },
  change,
  label,
  autoFocus,
  brief,
}: {
  value: MemoryLine
  change: (value: MemoryLine) => void
  label: string
  autoFocus?: boolean
  /** Leaves the details out, as long as there is no line. */
  brief?: boolean
}) {
  return (
    <>
      <input
        autoFocus={autoFocus}
        dir="auto"
        aria-label={label}
        placeholder={label}
        maxLength={limits.text}
        value={text}
        onChange={(event) => change({ text: event.target.value, details })}
      />
      {!brief && (
        <textarea
          dir="auto"
          rows={2}
          aria-label="Details"
          placeholder="Details, if there is more to it"
          maxLength={limits.details}
          value={details}
          onChange={(event) => change({ text, details: event.target.value })}
        />
      )}
    </>
  )
}

/** The field in place of a line that is being changed. It saves with Enter, or when it is left. */
export function MemoryField({
  line,
  save,
  close,
}: {
  line: MemoryLine
  save: (line: MemoryLine) => Promise<unknown>
  close: () => void
}) {
  const [value, setValue] = useState(line)
  const busy = useRef(false)
  async function done() {
    if (busy.current) return
    // A line without words would be gone. Forgetting it is another button.
    const text = value.text.trim() || line.text
    const details = value.details?.trim() ?? ''
    if (text === line.text && details === (line.details ?? '')) return close()
    busy.current = true
    try {
      await save({ text, details })
      close()
    } catch {
      // It stays open with what was written. Whoever saves says what went wrong.
    } finally {
      busy.current = false
    }
  }
  return (
    <div
      className="memory-field"
      onBlur={({ currentTarget, relatedTarget }) => {
        // It keeps the focus when only the window loses it, such as to copy something elsewhere.
        const inside = [relatedTarget, document.activeElement].some((now) => currentTarget.contains(now))
        if (!inside) void done()
      }}
      onKeyDown={(event) => {
        const { key, nativeEvent, target } = event
        const saves =
          key === 'Enter' && (target instanceof HTMLInputElement || event.metaKey || event.ctrlKey)
        if (nativeEvent.isComposing || (!saves && key !== 'Escape')) return
        event.preventDefault()
        event.stopPropagation()
        if (saves) void done()
        else close()
      }}
    >
      <MemoryInputs value={value} change={setValue} label="Change what is remembered" autoFocus />
    </div>
  )
}
