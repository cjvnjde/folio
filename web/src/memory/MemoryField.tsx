import { useRef, useState, type KeyboardEvent } from 'react'
import { forInputMethod } from '../ui/inputMethod'
import { useTouch } from '../ui/typing'

/** The most characters of a line and of its details. The server refuses more. */
const limits = { text: 300, details: 4000 }

export interface MemoryLine {
  /** Short, and known to the assistant in every chat. */
  text: string
  /** What doesn't fit into that. The assistant opens it when it needs it. */
  details?: string
}

/**
 * A line of memory and its details, as one field. Enter saves, like in a chat, and with Shift it
 * starts a new line. After the first line that is where the details are.
 */
export function MemoryInputs({
  value: { text, details = '' },
  change,
  save,
  label,
  autoFocus,
  brief,
}: {
  value: MemoryLine
  change: (value: MemoryLine) => void
  save: () => void
  label: string
  autoFocus?: boolean
  /** Leaves the details out, as long as there is no line. */
  brief?: boolean
}) {
  const more = useRef<HTMLTextAreaElement>(null)
  // A touch keyboard has no Shift+Enter. Its Enter starts a line in the details.
  const touch = useTouch()
  function enter(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || forInputMethod(event)) return
    const first = event.currentTarget instanceof HTMLInputElement
    if (event.shiftKey) {
      if (!first) return
      event.preventDefault()
      more.current?.focus()
    } else if (first || !touch || event.metaKey || event.ctrlKey) {
      event.preventDefault()
      save()
    }
  }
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
        onKeyDown={enter}
      />
      {!brief && (
        <textarea
          ref={more}
          dir="auto"
          rows={2}
          aria-label="Details"
          placeholder="Details, if there is more to it"
          maxLength={limits.details}
          value={details}
          onChange={(event) => change({ text, details: event.target.value })}
          onKeyDown={enter}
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
  /** It can still have the focus, which has to go somewhere then. */
  close: (focused: boolean) => void
}) {
  const [value, setValue] = useState(line)
  const field = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const leave = () => close(!!field.current?.contains(document.activeElement))
  async function done() {
    if (busy.current) return
    // A line without words would be gone. Forgetting it is another button.
    const text = value.text.trim() || line.text
    const details = value.details?.trim() ?? ''
    if (text === line.text && details === (line.details ?? '')) return leave()
    busy.current = true
    try {
      await save({ text, details })
      leave()
    } catch {
      // It stays open with what was written. Whoever saves says what went wrong.
    } finally {
      busy.current = false
    }
  }
  return (
    <div
      ref={field}
      className="field memory-field"
      onBlur={({ currentTarget, relatedTarget }) => {
        // It keeps the focus when only the window loses it, such as to copy something elsewhere.
        const inside = [relatedTarget, document.activeElement].some((now) => currentTarget.contains(now))
        if (!inside) void done()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || forInputMethod(event)) return
        event.preventDefault()
        event.stopPropagation()
        leave()
      }}
    >
      <MemoryInputs
        value={value}
        change={setValue}
        save={() => void done()}
        label="Change what is remembered"
        autoFocus
      />
    </div>
  )
}
