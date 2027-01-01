import { ContextMenu } from '@base-ui/react/context-menu'
import { ChevronRight, CodeXml, Maximize2, Minimize2 } from 'lucide-react'
import { useSyncExternalStore, type ReactNode } from 'react'
import type { CanvasEditor, CanvasState } from './canvasEditor'
import type { Choice } from './diagramShapes'

// What the right-click menus of all open diagrams have in common.

export function Submenu({ name, icon, children }: { name: string; icon: ReactNode; children: ReactNode }) {
  return (
    <ContextMenu.SubmenuRoot>
      <ContextMenu.SubmenuTrigger delay={0}>
        {icon} {name} <ChevronRight className="diagram-more" />
      </ContextMenu.SubmenuTrigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="folio-diagram-layer z-50" sideOffset={2} alignOffset={-6}>
          <ContextMenu.Popup className="menu">{children}</ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.SubmenuRoot>
  )
}

/** Pictures to choose from. Their names show on hover, and screen readers say them. */
export function ChoiceItems<Value extends string>({
  label,
  choices,
  chosen,
  pick,
}: {
  label: string
  choices: Choice<Value>[]
  chosen: string
  pick: (value: Value) => void
}) {
  return (
    <ContextMenu.RadioGroup
      className="diagram-choices"
      aria-label={label}
      value={chosen as Value}
      onValueChange={(value: Value) => pick(value)}
    >
      {choices.map(({ value, name, face }) => (
        <ContextMenu.RadioItem key={value} value={value} title={name} aria-label={name} closeOnClick>
          {face}
        </ContextMenu.RadioItem>
      ))}
    </ContextMenu.RadioGroup>
  )
}

/** Shows the diagram over the whole page, and its code. */
export function ViewItems<State extends CanvasState>({
  editor,
  canExpand,
}: {
  editor: CanvasEditor<State>
  canExpand: boolean
}) {
  const { big, markdown } = useSyncExternalStore(editor.subscribe, editor.getState)
  return (
    <>
      {canExpand && (
        <ContextMenu.Item onClick={() => editor.expand()}>
          {big ? <Minimize2 /> : <Maximize2 />} {big ? 'Fit diagram' : 'Expand diagram'}
        </ContextMenu.Item>
      )}
      <ContextMenu.Item onClick={editor.toggleMarkdown}>
        <CodeXml /> {markdown ? 'Hide source' : 'Show source'}
      </ContextMenu.Item>
    </>
  )
}
