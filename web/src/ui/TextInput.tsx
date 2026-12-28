import { useCallback, useLayoutEffect, useRef, type RefObject, type TextareaHTMLAttributes } from 'react'
import { forInputMethod } from './inputMethod'

/** A text field that grows with its text. Enter sends it, Shift+Enter starts a line. */
export function TextInput({
  send,
  inputRef,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  send: () => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const local = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? local
  const width = useRef(0)
  const size = useCallback(() => {
    const input = ref.current!
    input.style.height = 'auto'
    width.current = input.clientWidth
    // Without text it stays one line, however long its placeholder is.
    if (!input.value) return
    input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`
    width.current = input.clientWidth
  }, [ref])
  useLayoutEffect(size, [props.value, size])
  useLayoutEffect(() => {
    const input = ref.current!
    const observer = new ResizeObserver(() => {
      if (width.current !== input.clientWidth) size()
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [size, ref])
  return (
    <textarea
      {...props}
      ref={ref}
      rows={1}
      onKeyDown={(event) => {
        props.onKeyDown?.(event)
        if (!event.defaultPrevented && event.key === 'Enter' && !event.shiftKey && !forInputMethod(event)) {
          event.preventDefault()
          send()
        }
      }}
    />
  )
}
