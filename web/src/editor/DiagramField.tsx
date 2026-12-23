import { useEffectEvent, useLayoutEffect, useRef } from 'react'

/** The field for a text of an open diagram, in its place there. */
export function DiagramField({
  editor,
  name,
  value,
  typed,
  optional = false,
  keep,
  then,
}: {
  editor: { finish: (() => void) | undefined; stopTyping: () => void; focus: () => void }
  /** What it is, for screen readers. */
  name: string
  value: string
  /** The key that opened it, which replaces the text. */
  typed?: string
  /** Whether it can be empty. */
  optional?: boolean
  /** Takes another text. */
  keep: (text: string) => void
  /** What comes after Enter or Tab. */
  then?: (withMod: boolean) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const stop = (keeps: boolean) => {
    if (done.current) return
    done.current = true
    const text = field.current!.value.trim()
    const focused = document.activeElement === field.current
    editor.finish = undefined
    editor.stopTyping()
    if (keeps && text !== value && (text || optional)) keep(text)
    if (focused) editor.focus()
  }
  const start = useEffectEvent(() => {
    const node = field.current!
    editor.finish = () => stop(true)
    node.focus({ preventScroll: true })
    if (typed) node.setSelectionRange(1, 1)
    else node.select()
    return () => {
      // It can be gone from the canvas by a change somewhere else.
      if (!done.current) editor.finish = undefined
    }
  })
  useLayoutEffect(() => start(), [])
  return (
    <textarea
      ref={field}
      className="diagram-text nodrag nopan nowheel"
      rows={1}
      defaultValue={typed ?? value}
      autoCapitalize="sentences"
      autoComplete="off"
      aria-label={name}
      onBlur={() => stop(true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      // It has the menu of the browser, for the clipboard.
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        const { key } = event
        if (event.nativeEvent.isComposing) return
        if (key === 'Escape') stop(false)
        else if ((key === 'Enter' && !event.shiftKey) || key === 'Tab') {
          stop(true)
          then?.(event.metaKey || event.ctrlKey)
        } else return
        event.preventDefault()
      }}
    />
  )
}
