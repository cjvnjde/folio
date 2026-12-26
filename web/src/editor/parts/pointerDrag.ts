interface Drag {
  /** Gets the distance from where the pointer went down. */
  move: (dx: number, dy: number, event: PointerEvent) => void
  /** Runs once. The drag isn't complete when the browser or another gesture takes over. */
  end?: (complete: boolean) => void
}

/** Follows a pointer that went down on an element until it is released, also outside of it. */
export function pointerDrag(element: HTMLElement, start: PointerEvent, { move, end }: Drag) {
  const events = new AbortController()
  const follow = (type: keyof HTMLElementEventMap, run: (event: PointerEvent) => void) =>
    element.addEventListener(
      type,
      (event) => {
        if (event instanceof PointerEvent && event.pointerId === start.pointerId) run(event)
      },
      { signal: events.signal },
    )
  const stop = ({ type }: PointerEvent) => {
    events.abort()
    end?.(type === 'pointerup')
  }
  element.setPointerCapture(start.pointerId)
  follow('pointermove', (event) => move(event.clientX - start.clientX, event.clientY - start.clientY, event))
  follow('pointerup', stop)
  follow('pointercancel', stop)
  follow('lostpointercapture', stop)
}
