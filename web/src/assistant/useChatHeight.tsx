import { useState, type CSSProperties, type RefObject } from 'react'
import { ResizeHandle } from '../ui/ResizeHandle'
import { animateHeight } from './animateHeight'
import type { AssistantProps } from './types'

// Two lines of a message.
const smallest = 88
// These are in assistant.css too: the most that a conversation takes by itself, and when it is large.
const usual = () => Math.min(495, window.innerHeight * 0.56)
const largest = () => window.innerHeight * 0.75 - 102

/**
 * The height of the conversation over the note. By itself, it is as high as its messages, up to a
 * limit. The owner can drag its upper edge, and for a while make it large with a button.
 */
export function useChatHeight(
  log: RefObject<HTMLDivElement | null>,
  { chatHeight, setChatHeight }: Pick<AssistantProps, 'chatHeight' | 'setChatHeight'>,
) {
  const [expanded, expand] = useState(false)
  const [dragged, drag] = useState<number>()
  const height = dragged ?? (expanded ? undefined : chatHeight)
  // One that was dragged that far can only get smaller with the button.
  const tall = (chatHeight ?? 0) >= largest()
  const large = expanded || tall

  function change(update: () => void) {
    const element = log.current
    const atEnd = element && element.scrollHeight - element.scrollTop - element.clientHeight < 4
    animateHeight(element, update)
    if (atEnd) element.scrollTop = element.scrollHeight
  }
  return {
    large,
    className: height !== undefined ? 'is-sized' : expanded && 'is-large',
    style:
      height === undefined
        ? undefined
        : ({ '--chat-height': `${Math.max(smallest, height)}px` } as CSSProperties),
    toggle: () =>
      change(() => {
        if (tall) setChatHeight()
        expand(!large)
      }),
    /** The button counts only until the owner leaves the chat. */
    leave: () => expand(false),
    handle: (
      <ResizeHandle
        label="chat"
        edge="top"
        size={Math.round(height ?? usual())}
        min={smallest}
        max={window.innerHeight}
        // The styles keep it below the bar of the page.
        measure={() => ({ size: log.current!.offsetHeight, room: Infinity })}
        drag={drag}
        save={(size) => {
          const update = () => {
            expand(false)
            setChatHeight(size)
          }
          // Only the way back to the default is a jump.
          if (size === undefined) change(update)
          else update()
        }}
      />
    ),
  }
}
