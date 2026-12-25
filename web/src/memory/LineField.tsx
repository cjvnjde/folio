import { useRef, useState } from 'react'

/** The most characters of a line. The server refuses a longer one. */
export const lineLimit = 300

/** The field in place of a line that is being changed. It saves with Enter, or when it is left. */
export function LineField({
  text,
  save,
  close,
}: {
  text: string
  save: (text: string) => Promise<void>
  close: () => void
}) {
  const [value, setValue] = useState(text)
  const busy = useRef(false)
  async function done() {
    const next = value.trim()
    if (busy.current) return
    if (!next || next === text) return close()
    busy.current = true
    try {
      await save(next)
      close()
    } catch {
      // It stays open with what was written. Whoever saves says what went wrong.
    } finally {
      busy.current = false
    }
  }
  return (
    <input
      autoFocus
      className="memory-field"
      aria-label="Change what is remembered"
      maxLength={lineLimit}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => void done()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') close()
        else void done()
      }}
    />
  )
}
