import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, Group, Network, Trash2, Ungroup } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { MenuPopup } from '../../ui/MenuPopup'
import { ShelfButton, Tool } from '../parts/ToolButtons'
import { CanvasTools, Choices, ViewTools } from './CanvasTools'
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
  const { flow, picture, message, picked, more } = useSyncExternalStore(editor.subscribe, editor.getState)
  const [open, setOpen] = useState<'shapes' | 'style'>()
  const box = picked?.kind === 'box' && !more.size ? flow?.boxes.get(picked.id) : undefined
  const arrow = picked?.kind === 'arrow' ? flow?.arrow(picked.id) : undefined
  const shelf = flow && (open !== 'style' || box || arrow) ? open : undefined

  const menu = (name: NonNullable<typeof open>, label: string, face?: ReactNode) => (
    <ShelfButton
      name={label}
      face={face}
      isOpen={shelf === name}
      disabled={!flow}
      toggle={() => setOpen(shelf === name ? undefined : name)}
    />
  )
  // These go on with something else, so their shelf has done its work.
  const then = (action: () => unknown) => {
    setOpen(undefined)
    void action()
  }
  // It opened as code. A mistake already shows in place of the picture.
  if (!flow && !picture) return <CanvasTools message={message} />

  const remove = {
    box: more.size ? 'Delete boxes' : 'Delete box',
    arrow: 'Delete arrow',
    group: 'Ungroup',
  }
  return (
    <CanvasTools
      message={message}
      shelf={
        shelf && (
          <div key={shelf} className="edit-shelf diagram-shelf">
            {shelf === 'shapes' && (
              <Choices
                label="Add"
                choices={moreShapes}
                pick={(shape) => then(() => editor.addShape(shape))}
              />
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
        )
      }
    >
      {quickShapes.map(({ value, name, face }) => (
        <Tool key={value} name={name} icon={face} disabled={!flow} act={() => editor.addShape(value)} />
      ))}
      {menu('shapes', 'More shapes')}
      <Tool
        name={picked?.kind === 'box' ? 'Group' : 'Add group'}
        icon={<Group />}
        disabled={!flow}
        act={() => then(() => editor.group())}
      />
      {flow && picked && (
        <>
          <hr />
          {box && menu('style', 'Shape', faceOf(shapeChoices, box.shape))}
          {arrow && menu('style', 'Style', <ArrowPicture arrow={arrow} />)}
          <Tool
            name={remove[picked.kind]}
            icon={picked.kind === 'group' ? <Ungroup /> : <Trash2 />}
            act={editor.remove}
          />
        </>
      )}
      <span className="edit-space" />
      {flow && picked && <hr />}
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
      <ViewTools editor={editor} canExpand={!!flow} />
    </CanvasTools>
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
