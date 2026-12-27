import { Menu } from '@base-ui/react/menu'
import type { EditorView } from '@codemirror/view'
import { MenuChoice, MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { openAtMark, type AtMark } from '../parts/atMark'
import { BlockIcon } from '../parts/BlockIcon'
import { calloutAt, calloutStyle, calloutTypes, setCalloutType, type CalloutType } from './callouts'

function TypeMenu({
  button,
  root,
  finalFocus,
  current,
  pick,
}: AtMark & { current: string; pick: (type: CalloutType) => void }) {
  return (
    <MenuRoot {...root}>
      <MenuPopup label="Type of callout" anchor={button} align="start" finalFocus={finalFocus}>
        <Menu.RadioGroup value={current}>
          {calloutTypes.map(({ type, label }) => {
            const { kind, icon } = calloutStyle(type)
            return (
              <MenuChoice
                key={type}
                value={type}
                className={`callout callout-${kind}`}
                onClick={() => pick(type)}
              >
                <BlockIcon name={icon} />
                {label}
              </MenuChoice>
            )
          })}
        </Menu.RadioGroup>
      </MenuPopup>
    </MenuRoot>
  )
}

/** Lists the types of a callout below its icon. */
export function openCalloutMenu(view: EditorView, button: HTMLElement) {
  const callout = calloutAt(view.state, view.posAtDOM(button))
  if (!callout) return
  // A phone keeps its keyboard as it was.
  const writing = view.hasFocus
  const back = () => writing && view.focus()
  const pick = (type: CalloutType) => {
    const now = calloutAt(view.state, view.posAtDOM(button))
    const change = now && setCalloutType(now, type)
    if (change) view.dispatch(change)
  }
  openAtMark(button, back, (mark) => <TypeMenu {...mark} current={callout.name.toLowerCase()} pick={pick} />)
}
