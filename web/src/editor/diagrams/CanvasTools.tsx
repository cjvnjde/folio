import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, CodeXml, Maximize2, Minimize2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { Tool } from '../parts/ToolButtons'
import type { CanvasEditor, CanvasState } from './canvasEditor'
import type { Choice } from './diagramShapes'

// What the toolbars of all open diagrams have in common.

/** The toolbar, or only what is wrong when there is nothing to change. */
export function CanvasTools({
  message,
  children,
  shelf,
}: {
  message: string
  children?: ReactNode
  /** The row that a menu button opens. */
  shelf?: ReactNode
}) {
  const why = message && (
    <p role="status" className="diagram-message">
      {message}
    </p>
  )
  if (!children) return why && <div className="edit-tools">{why}</div>
  return (
    <div
      role="group"
      aria-label="Diagram tools"
      className="edit-tools"
      // Pressing a button leaves the text field and what is picked as they are.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="edit-row">{children}</div>
      {why}
      {shelf}
    </div>
  )
}

/** Shows the diagram over the whole page, and its code. */
export function SizeAndCode<State extends CanvasState>({
  editor,
  canExpand,
}: {
  editor: CanvasEditor<State>
  canExpand: boolean
}) {
  const { big, markdown } = editor.getState()
  return (
    <>
      <Tool
        name={big ? 'Fit diagram' : 'Expand diagram'}
        icon={big ? <Minimize2 /> : <Maximize2 />}
        disabled={!canExpand && !big}
        act={() => editor.expand()}
      />
      <Tool
        name={markdown ? 'Hide source' : 'Show source'}
        icon={<CodeXml />}
        pressed={markdown}
        act={editor.toggleMarkdown}
      />
    </>
  )
}

/** A row of pictures. Their names show on hover, and screen readers say them. */
export function Choices<Value extends string>({
  label,
  choices,
  chosen,
  pick,
}: {
  label: string
  choices: Choice<Value>[]
  /** The current one. Without it, each is something to do. */
  chosen?: string
  pick: (value: Value) => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="diagram-choices"
      // All pictures of a shelf get the same room.
      style={{ flexGrow: choices.length }}
    >
      {choices.map(({ value, name, face }) => (
        <Tool
          key={value}
          name={name}
          icon={face}
          pressed={chosen === undefined ? undefined : chosen === value}
          act={() => pick(value)}
        />
      ))}
    </div>
  )
}

/** A button with a list of names to choose from, like the other menus of the app. */
export function ChoiceMenu<Value extends string, State extends CanvasState>({
  editor,
  name,
  text,
  align = 'start',
  choices,
  chosen,
  disabled,
  pick,
}: {
  editor: CanvasEditor<State>
  name: string
  /** What the button says. Without it, there is only the arrow. */
  text?: string
  align?: 'start' | 'end'
  choices: (Omit<Choice<Value>, 'face'> & { face?: ReactNode })[]
  /** The current one. Without it, each is something to do. */
  chosen?: string
  disabled?: boolean
  pick: (value: Value) => unknown
}) {
  return (
    <MenuRoot>
      <Menu.Trigger
        className={text ? 'edit-menu has-name' : 'edit-menu is-narrow'}
        title={name}
        aria-label={name}
        disabled={disabled}
      >
        {text}
        <ChevronDown />
      </Menu.Trigger>
      <MenuPopup
        label={name}
        layer="folio-diagram-layer z-50"
        align={align}
        sideOffset={9}
        // What was added can have its text open for typing.
        finalFocus={() => {
          if (!editor.getState().typing) editor.focus()
          return false
        }}
      >
        <Menu.RadioGroup value={chosen ?? null}>
          {choices.map(({ value, name, face }) => (
            // The current one can be picked again, such as to arrange everything once more.
            <Menu.RadioItem key={value} value={value} closeOnClick onClick={() => void pick(value)}>
              {face} <span>{name}</span>
              <Menu.RadioItemIndicator>
                <Check size={15} />
              </Menu.RadioItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </MenuPopup>
    </MenuRoot>
  )
}
