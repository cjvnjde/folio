import type { PointerEvent, TouchEvent } from 'react'
import type { BaseUIEvent } from '@base-ui/react/types'

// A swipe to the right anywhere on the page brings in the file tree, since
// phones keep the very edge of the screen for going back. The page itself stays
// what it is: the drawer would hide it from screen readers and take over mice.
export const swipeOpen = {
  role: undefined,
  'aria-hidden': undefined,
  style: { pointerEvents: undefined, touchAction: undefined },
  // Only a clearly sideways move counts, anything else may be a tap or scrolls.
  'data-base-ui-swipe-ignore': 'y',
  onPointerDown: (event: BaseUIEvent<PointerEvent<HTMLDivElement>>) => event.preventBaseUIHandler(),
  onTouchStart: (event: BaseUIEvent<TouchEvent<HTMLDivElement>>) => {
    const page = event.currentTarget
    const target = event.target as Element
    // Menus and dialogs of the page are inside it for React only. Cards can be dragged.
    let swipes = page.contains(target) && !target.closest('.ai-layer, dialog, video, audio, .view-drags')
    // Scrolling a wide table back to its start shouldn't go on to the drawer.
    for (let el: Element | null = target; swipes && el !== page; el = el!.parentElement)
      swipes = !el!.scrollLeft
    // Over text the editor told its own menu to leave the touch alone, not this.
    Object.assign(event, { baseUIHandlerPrevented: !swipes })
  },
}
