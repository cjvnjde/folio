import { useEffect, useState, type RefObject } from 'react'
import { Tooltip } from '@base-ui/react/tooltip'
import { whileResting } from '../../ui/rest'

/** Says all of what the button has room for only in part, while the mouse rests on it or a key brought the focus. */
export function ModelTip({
  button,
  side,
  text,
  hidden,
}: {
  button: RefObject<HTMLButtonElement | null>
  side: 'top' | 'bottom'
  text: string
  hidden: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const element = button.current!
    const ends = new AbortController()
    const { signal } = ends
    const close = () => setOpen(false)
    whileResting(
      element,
      (_at, shown) => {
        setOpen(true)
        shown.addEventListener('abort', close, { once: true })
      },
      signal,
    )
    // A tap focuses it too. What shows up then could move the page away under the finger.
    element.addEventListener('focus', () => element.matches(':focus-visible') && setOpen(true), { signal })
    element.addEventListener('blur', close, { signal })
    return () => ends.abort()
  }, [button])
  return (
    <Tooltip.Root open={open && !hidden} disableHoverablePopup>
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="ai-menu-anchor"
          anchor={button}
          side={side}
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          <Tooltip.Popup className="ai-context-tooltip" role="tooltip">
            {text}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
