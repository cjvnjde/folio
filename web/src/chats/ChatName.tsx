import { useRef } from 'react'
import { forInputMethod } from '../ui/inputMethod'
import { longestTitle } from './title'

/**
 * The field in place of the name of a chat that is being changed. It saves with Enter, or
 * when it is left. An empty one gives the chat the name that it had by itself.
 */
export function ChatName({
  title,
  save,
  close,
}: {
  title: string
  save: (title: string) => Promise<void>
  /** The keyboard ended it, so the focus has to go somewhere. */
  close: (byKey: boolean) => void
}) {
  const busy = useRef(false)
  async function done(field: HTMLInputElement, byKey = false) {
    const next = field.value.trim()
    if (busy.current) return
    if (next === title) return close(byKey)
    busy.current = true
    try {
      await save(next)
      close(byKey)
    } catch {
      // It stays open with what was written. Whoever saves says what went wrong.
      busy.current = false
    }
  }
  return (
    <input
      autoFocus
      className="chat-name"
      aria-label="Name of the chat"
      maxLength={longestTitle}
      autoComplete="off"
      defaultValue={title}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => void done(event.currentTarget)}
      onKeyDown={(event) => {
        if (forInputMethod(event) || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Enter') return void done(event.currentTarget, true)
        busy.current = true
        close(true)
      }}
    />
  )
}
