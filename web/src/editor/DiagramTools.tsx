import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, Code, Group, Maximize2, Minimize2, Network, Trash2, Ungroup } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { MenuPopup } from '../ui/MenuPopup'
import type { DiagramEditor } from './diagramEditor'
import {
  ArrowPicture,
  directionChoices,
  endChoices,
  ending,
  endingOf,
  lineChoices,
  moreShapes,
  quickShapes,
  shapeChoices,
  type Choice,
} from './diagramShapes'
import type { Direction } from './flowchart'

/** Adds shapes, changes what is picked and arranges everything, below the open diagram. */
export function DiagramTools({ editor }: { editor: DiagramEditor }) {
  const { flow, picture, message, picked, more, big, markdown } = useSyncExternalStore(
    editor.subscribe,
    editor.getState,
  )
  const [open, setOpen] = useState<'shapes' | 'style'>()
  const box = picked?.kind === 'box' && !more.size ? flow?.boxes.get(picked.id) : undefined
  const arrow = picked?.kind === 'arrow' ? flow?.arrow(picked.id) : undefined
  const shelf = flow && (open !== 'style' || box || arrow) ? open : undefined

  const menu = (name: NonNullable<typeof open>, label: string, face?: ReactNode) => (
    <button
      type="button"
      className={face ? 'edit-menu' : 'edit-menu is-narrow'}
      title={label}
      aria-label={label}
      aria-expanded={shelf === name}
      disabled={!flow}
      onClick={() => setOpen(shelf === name ? undefined : name)}
    >
      {face}
      <ChevronDown />
    </button>
  )
  // These go on with something else, so their shelf has done its work.
  const then = (action: () => unknown) => {
    setOpen(undefined)
    void action()
  }
  const why = message && (
    <p role="status" className="diagram-message">
      {message}
    </p>
  )
  // It opened as code. A mistake already shows in place of the picture.
  if (!flow && !picture) return why && <div className="edit-tools">{why}</div>

  const remove = {
    box: more.size ? 'Delete boxes' : 'Delete box',
    arrow: 'Delete arrow',
    group: 'Ungroup',
  }
  const group = picked?.kind === 'box' ? 'Group' : 'Add group'
  const expand = big ? 'Fit diagram' : 'Expand diagram',
    source = markdown ? 'Hide source' : 'Show source'
  return (
    <div
      role="group"
      aria-label="Diagram tools"
      className="edit-tools"
      // Pressing a button leaves the text field and what is picked as they are.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="edit-row">
        {quickShapes.map(({ value, name, face }) => (
          <button
            key={value}
            type="button"
            title={name}
            aria-label={name}
            disabled={!flow}
            onClick={() => void editor.addShape(value)}
          >
            {face}
          </button>
        ))}
        {menu('shapes', 'More shapes')}
        <button
          type="button"
          title={group}
          aria-label={group}
          disabled={!flow}
          onClick={() => then(() => editor.group())}
        >
          <Group />
        </button>
        {flow && picked && (
          <>
            <hr />
            {box && menu('style', 'Shape', faceOf(shapeChoices, box.shape))}
            {arrow && menu('style', 'Style', <ArrowPicture arrow={arrow} />)}
            <button
              type="button"
              title={remove[picked.kind]}
              aria-label={remove[picked.kind]}
              onClick={() => void editor.remove()}
            >
              {picked.kind === 'group' ? <Ungroup /> : <Trash2 />}
            </button>
          </>
        )}
        <span className="diagram-end">
          <button
            type="button"
            className="diagram-arrange"
            title="Arrange"
            aria-label="Arrange"
            disabled={!flow}
            onClick={() => then(() => editor.arrange())}
          >
            <Network />
            <span>Arrange</span>
          </button>
          <Directions editor={editor} direction={flow?.direction} />
          <hr />
          <button
            type="button"
            title={expand}
            aria-label={expand}
            disabled={!flow && !big}
            onClick={() => editor.expand()}
          >
            {big ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button
            type="button"
            title={source}
            aria-label={source}
            aria-pressed={markdown}
            onClick={editor.toggleMarkdown}
          >
            <Code />
          </button>
        </span>
      </div>
      {why}
      {shelf && (
        <div key={shelf} className="edit-shelf diagram-shelf">
          {shelf === 'shapes' && (
            <Choices label="Add" choices={moreShapes} pick={(shape) => then(() => editor.addShape(shape))} />
          )}
          {shelf === 'style' && box && (
            <Choices
              label="Shape"
              choices={shapeChoices}
              chosen={box.shape}
              pick={(shape) => void editor.reshape(box.id, shape)}
            />
          )}
          {shelf === 'style' && arrow && (
            <>
              <Choices
                label="Line"
                choices={lineChoices}
                chosen={arrow.line}
                pick={(line) => void editor.restyle(arrow.id, { line })}
              />
              <hr />
              <Choices
                label="Ends"
                choices={endChoices}
                chosen={endingOf(arrow)}
                pick={(end) => void editor.restyle(arrow.id, ending(end))}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
}

const faceOf = (choices: Choice<string>[], value: string) =>
  (choices.find((one) => one.value === value) ?? choices[0]).face

/** The ways that Arrange can go, as a list like the other menus of the app. */
function Directions({ editor, direction }: { editor: DiagramEditor; direction?: Direction }) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="edit-menu is-narrow"
        title="Direction"
        aria-label="Direction"
        disabled={!direction}
      >
        <ChevronDown />
      </Menu.Trigger>
      <MenuPopup
        label="Direction"
        layer="folio-diagram-layer z-50"
        align="end"
        sideOffset={9}
        finalFocus={() => {
          editor.focus()
          return false
        }}
      >
        <Menu.RadioGroup value={direction ?? null}>
          {directionChoices.map(({ value, name, face }) => (
            <Menu.RadioItem
              key={value}
              value={value}
              closeOnClick
              // The current one arranges everything again.
              onClick={() => void editor.arrange(value)}
            >
              {face} <span>{name}</span>
              <Menu.RadioItemIndicator>
                <Check size={15} />
              </Menu.RadioItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </MenuPopup>
    </Menu.Root>
  )
}

/** A row of pictures. Their names show on hover, and screen readers say them. */
function Choices<Value extends string>({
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
        <button
          key={value}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={chosen === undefined ? undefined : chosen === value}
          onClick={() => pick(value)}
        >
          {face}
        </button>
      ))}
    </div>
  )
}
