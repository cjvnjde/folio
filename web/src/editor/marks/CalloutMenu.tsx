import { Menu } from '@base-ui/react/menu'
import type { EditorView } from '@codemirror/view'
import { Check } from 'lucide-react'
import { MenuPopup } from '../../ui/MenuPopup'
import { BlockIcon } from '../parts/BlockIcon'
import { calloutAt, calloutStyle, calloutTypes, setCalloutType, type CalloutType } from './callouts'
import { render, unmount } from '../parts/reactWidget'

// The open list of types. It is only drawn when someone asks for it, since a note can
// have many callouts.
let shown: { button: HTMLElement; close: () => void } | undefined

function TypeMenu(props: {
  button: HTMLElement
  open: boolean
  current: string
  pick: (type: CalloutType) => void
  close: () => void
  closed: () => void
  back: () => void
}) {
  const { button, open, current, pick, close, closed, back } = props
  return (
    <Menu.Root
      modal={false}
      open={open}
      onOpenChange={(open) => open || close()}
      onOpenChangeComplete={(open) => open || closed()}
    >
      <MenuPopup
        label="Type of callout"
        anchor={button}
        align="start"
        finalFocus={() => {
          back()
          return false
        }}
      >
        <Menu.RadioGroup value={current}>
          {calloutTypes.map(({ type, label }) => {
            const { kind, icon } = calloutStyle(type)
            return (
              <Menu.RadioItem
                key={type}
                value={type}
                closeOnClick
                className={`callout callout-${kind}`}
                onClick={() => pick(type)}
              >
                <BlockIcon name={icon} />
                {label}
                <Menu.RadioItemIndicator>
                  <Check size={15} />
                </Menu.RadioItemIndicator>
              </Menu.RadioItem>
            )
          })}
        </Menu.RadioGroup>
      </MenuPopup>
    </Menu.Root>
  )
}

/** Lists the types of a callout below its icon. A second press closes the list. */
export function openCalloutMenu(view: EditorView, button: HTMLElement) {
  if (shown?.button === button) return shown.close()
  shown?.close()
  const callout = calloutAt(view.state, view.posAtDOM(button))
  if (!callout) return
  const host = document.createElement('span')
  // A phone keeps its keyboard as it was.
  const writing = view.hasFocus
  const draw = (open: boolean) =>
    render(
      host,
      <TypeMenu
        button={button}
        open={open}
        current={callout.name.toLowerCase()}
        pick={(type) => {
          const now = calloutAt(view.state, view.posAtDOM(button))
          const change = now && setCalloutType(now, type)
          if (change) view.dispatch(change)
        }}
        close={() => menu.close()}
        closed={() => unmount(host)}
        back={() => writing && view.focus()}
      />,
    )
  const menu = {
    button,
    close() {
      if (shown === menu) shown = undefined
      button.setAttribute('aria-expanded', 'false')
      draw(false)
    },
  }
  shown = menu
  button.setAttribute('aria-expanded', 'true')
  draw(true)
}

/** Closes the list when its icon goes away. */
export function closeCalloutMenu(button: HTMLElement) {
  if (shown?.button === button) shown.close()
}
