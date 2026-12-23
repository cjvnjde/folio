import { useCallback, useLayoutEffect, useRef, type RefObject, type TextareaHTMLAttributes } from 'react'

/** A text field that grows with its text. Enter sends it, Shift+Enter starts a line. */
export function TextInput({
  send,
  inputRef,
  expandable,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  send: () => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
  expandable?: boolean
}) {
  const local = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? local
  const width = useRef(0)
  const size = useCallback(() => {
    const input = ref.current!
    const parent = expandable ? input.closest('.ai-controls') : null
    // Measure the inline width even when expanded, so wrapping cannot oscillate.
    parent?.classList.remove('is-multiline')
    input.style.height = 'auto'
    width.current = input.clientWidth
    // Without text it stays one line, however long its placeholder is.
    if (!input.value) return
    if (parent && input.scrollHeight > input.clientHeight + 1) parent.classList.add('is-multiline')
    input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`
    width.current = input.clientWidth
  }, [expandable, ref])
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
        if (
          !event.defaultPrevented &&
          event.key === 'Enter' &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          event.preventDefault()
          send()
        }
      }}
    />
  )
}
