import { ChevronDown, CodeXml, Maximize2, Minimize2 } from 'lucide-react'
import type { ReactNode } from 'react'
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

export function Tool({
  name,
  icon,
  act,
  ...rest
}: {
  name: string
  icon: ReactNode
  act: () => unknown
  className?: string
  disabled?: boolean
  pressed?: boolean
}) {
  const { pressed, ...others } = rest
  return (
    <button
      type="button"
      title={name}
      aria-label={name}
      aria-pressed={pressed}
      onClick={() => void act()}
      {...others}
    >
      {icon}
    </button>
  )
}

/** Opens a shelf below the row, or closes it. */
export const ShelfButton = ({
  name,
  face,
  isOpen,
  disabled,
  toggle,
}: {
  name: string
  face?: ReactNode
  isOpen: boolean
  disabled?: boolean
  toggle: () => void
}) => (
  <button
    type="button"
    className={face ? 'edit-menu' : 'edit-menu is-narrow'}
    title={name}
    aria-label={name}
    aria-expanded={isOpen}
    disabled={disabled}
    onClick={toggle}
  >
    {face}
    <ChevronDown />
  </button>
)

/** Shows the diagram over the whole page, and its code. */
export function ViewTools<State extends CanvasState>({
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
