import { useState, type CSSProperties, type RefObject } from 'react'
import { ResizeHandle } from '../ui/ResizeHandle'
import { animateHeight } from './field/animateHeight'
import type { AssistantProps } from './state/types'

// Two lines of a message.
const smallest = 88
// This is in header/header.css too: the most that a conversation takes by itself.
const usual = () => Math.min(495, window.innerHeight * 0.56)

/**
 * The height of the conversation over the note. By itself, it is as high as its messages, up to a
 * limit. The owner can drag its upper edge.
 */
export function useChatHeight(
  log: RefObject<HTMLDivElement | null>,
  { chatHeight, setChatHeight }: Pick<AssistantProps, 'chatHeight' | 'setChatHeight'>,
) {
  const [dragged, drag] = useState<number>()
  const height = dragged ?? chatHeight

  /** Goes back to the default, which is a jump. */
  function reset() {
    const element = log.current
    const atEnd = element && element.scrollHeight - element.scrollTop - element.clientHeight < 4
    animateHeight(element, () => setChatHeight())
    if (atEnd) element.scrollTop = element.scrollHeight
  }
  return {
    className: height !== undefined && 'is-sized',
    style:
      height === undefined
        ? undefined
        : ({ '--chat-height': `${Math.max(smallest, height)}px` } as CSSProperties),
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
        save={(size) => (size === undefined ? reset() : setChatHeight(size))}
      />
    ),
  }
}
