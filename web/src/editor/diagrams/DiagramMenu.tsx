import { ContextMenu } from '@base-ui/react/context-menu'
import { ArrowRight, Check, Group, Network, PenLine, Plus, Trash2, Ungroup } from 'lucide-react'
import { Choices, Submenu, ViewItems } from './CanvasMenu'
import type { DiagramEditor } from './diagramEditor'
import {
  ArrowPicture,
  endChoices,
  ending,
  endingOf,
  lineChoices,
  quickShapes,
  shapeChoices,
} from './diagramShapes'
import type { Point } from './flowPicture'

/** What the right-click menu has for a place in an open diagram. */
export function DiagramMenu({ editor, at }: { editor: DiagramEditor; at: Point }) {
  const { flow, picked, more } = editor.getState()
  const box = picked?.kind === 'box' ? flow?.boxes.get(picked.id) : undefined
  const arrow = picked?.kind === 'arrow' ? flow?.arrow(picked.id) : undefined
  const remove = (
    <>
      <ContextMenu.Separator />
      <ContextMenu.Item className="danger" onClick={() => void editor.remove()}>
        <Trash2 /> Delete {more.size ? 'boxes' : box ? 'box' : 'arrow'}
      </ContextMenu.Item>
    </>
  )
  const add = (
    <>
      <ContextMenu.Group className="diagram-choices is-quick" aria-label="Add">
        {quickShapes.map(({ value, name, face }) => (
          <ContextMenu.Item
            key={value}
            title={name}
            aria-label={name}
            onClick={() => void editor.addAt(at, value)}
          >
            {face}
          </ContextMenu.Item>
        ))}
      </ContextMenu.Group>
      <ContextMenu.Item onClick={() => void editor.group(at)}>
        <Group /> Add group
      </ContextMenu.Item>
      <ContextMenu.Separator />
    </>
  )
  const wrap = (
    <ContextMenu.Item onClick={() => void editor.group()}>
      <Group /> {flow?.groups.size ? 'New group' : 'Group'}
    </ContextMenu.Item>
  )
  if (box && more.size)
    return (
      <>
        {wrap}
        {remove}
      </>
    )
  if (picked?.kind === 'group' && flow)
    return (
      <>
        {add}
        <ContextMenu.Item onClick={() => editor.type({ kind: 'group', id: picked.id })}>
          <PenLine /> Edit title
        </ContextMenu.Item>
        <ContextMenu.Item onClick={() => void editor.remove()}>
          <Ungroup /> Ungroup
        </ContextMenu.Item>
      </>
    )
  if (box) {
    const others = [...flow!.boxes.values()].filter(({ id }) => id !== box.id)
    return (
      <>
        <ContextMenu.Item onClick={() => editor.type({ kind: 'box', id: box.id })}>
          <PenLine /> Edit text
        </ContextMenu.Item>
        <ContextMenu.Item onClick={() => void editor.addNext(box.id)}>
          <Plus /> Add next box
        </ContextMenu.Item>
        {!!others.length && (
          <Submenu name="Connect to" icon={<ArrowRight />}>
            {others.map(({ id, label }) => (
              <ContextMenu.Item key={id} onClick={() => void editor.connect(box.id, id)}>
                <span className="diagram-name">{label}</span>
              </ContextMenu.Item>
            ))}
          </Submenu>
        )}
        <Submenu name="Shape" icon={faceOf(box.shape)}>
          <Choices
            label="Shape"
            choices={shapeChoices}
            chosen={box.shape}
            pick={(shape) => void editor.reshape(box.id, shape)}
          />
        </Submenu>
        {flow!.groups.size ? (
          <Submenu name="Group" icon={<Group />}>
            {wrap}
            <ContextMenu.Separator />
            <ContextMenu.RadioGroup
              value={flow!.groupOf(box.id)}
              onValueChange={(group: string) => void editor.regroup(box.id, group)}
            >
              {['', ...flow!.groups.keys()].map((id) => (
                <ContextMenu.RadioItem key={id} value={id} closeOnClick>
                  <span className="diagram-name">{id ? flow!.nameOf(id) : 'No group'}</span>
                  <ContextMenu.RadioItemIndicator>
                    <Check size={15} />
                  </ContextMenu.RadioItemIndicator>
                </ContextMenu.RadioItem>
              ))}
            </ContextMenu.RadioGroup>
          </Submenu>
        ) : (
          wrap
        )}
        {remove}
      </>
    )
  }
  if (arrow)
    return (
      <>
        <ContextMenu.Item onClick={() => editor.type({ kind: 'arrow', id: arrow.id })}>
          <PenLine /> {arrow.label ? 'Edit label' : 'Add label'}
        </ContextMenu.Item>
        <Submenu name="Style" icon={<ArrowPicture arrow={arrow} />}>
          <Choices
            label="Line"
            choices={lineChoices}
            chosen={arrow.line}
            pick={(line) => void editor.restyle(arrow.id, { line })}
          />
          <ContextMenu.Separator />
          <Choices
            label="Ends"
            choices={endChoices}
            chosen={endingOf(arrow)}
            pick={(end) => void editor.restyle(arrow.id, ending(end))}
          />
        </Submenu>
        {remove}
      </>
    )
  return (
    <>
      {flow && (
        <>
          {add}
          <ContextMenu.Item onClick={() => void editor.arrange()}>
            <Network /> Arrange
          </ContextMenu.Item>
        </>
      )}
      <ViewItems editor={editor} canExpand={!!flow} />
    </>
  )
}

const faceOf = (shape: string) => (shapeChoices.find(({ value }) => value === shape) ?? shapeChoices[0]).face
