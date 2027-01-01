import { ContextMenu } from '@base-ui/react/context-menu'
import {
  ArrowRight,
  ListOrdered,
  PenLine,
  Repeat,
  Reply,
  Rows2,
  StickyNote,
  Trash2,
  Ungroup,
} from 'lucide-react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { ChoiceItems, Submenu, ViewItems } from './CanvasMenu'
import { hasParts } from './sequence'
import type { SequenceEditor } from './sequenceEditor'
import {
  faceOf,
  messageEnds,
  MessagePicture,
  numbersName,
  personChoices,
  removals,
  strokeChoices,
} from './sequenceShapes'

/** What the right-click menu has for a place in an open sequence diagram. */
export function SequenceMenu({ editor, index }: { editor: SequenceEditor; index: number }) {
  const { seq, picked, more } = useSyncExternalStore(editor.subscribe, editor.getState)
  const item = (icon: ReactNode, name: string, act: () => unknown) => (
    <ContextMenu.Item onClick={() => void act()}>
      {icon} {name}
    </ContextMenu.Item>
  )
  const remove = () => (
    <>
      <ContextMenu.Separator />
      <ContextMenu.Item className="danger" onClick={() => void editor.remove()}>
        <Trash2 /> {more.size ? 'Delete' : removals[picked!.kind]}
      </ContextMenu.Item>
    </>
  )
  const wrap = item(<Repeat />, 'Put in a loop', () => editor.wrap())
  if (more.size)
    return (
      <>
        {wrap}
        {remove()}
      </>
    )
  const person = picked?.kind === 'person' ? seq?.person(picked.id) : undefined
  const token = picked && picked.kind !== 'person' ? seq?.get(picked.id) : undefined
  const edit = (name = 'Edit text') => item(<PenLine />, name, () => editor.type(picked!))
  const note = item(<StickyNote />, 'Add note', editor.addNote)
  if (person)
    return (
      <>
        {edit('Edit name')}
        {item(<ArrowRight />, 'Add message', editor.addNext)}
        {note}
        <Submenu name="Shape" icon={faceOf(person.kind)}>
          <ChoiceItems
            label="Shape"
            choices={personChoices}
            chosen={person.kind}
            pick={(kind) => void editor.setPerson(person.id, { kind })}
          />
        </Submenu>
        {remove()}
      </>
    )
  if (token?.type === 'message')
    return (
      <>
        {edit()}
        {item(<Reply />, 'Reply', editor.addNext)}
        {note}
        {wrap}
        <Submenu name="Style" icon={<MessagePicture message={token} />}>
          <ChoiceItems
            label="Line"
            choices={strokeChoices}
            chosen={token.stroke}
            pick={(stroke) => void editor.setMessage(token.id, { stroke })}
          />
          <ContextMenu.Separator />
          <ChoiceItems
            label="Ends"
            choices={messageEnds}
            chosen={token.end}
            pick={(end) => void editor.setMessage(token.id, { end })}
          />
        </Submenu>
        {remove()}
      </>
    )
  if (token?.type === 'note')
    return (
      <>
        {edit()}
        {wrap}
        {remove()}
      </>
    )
  if (token?.type === 'open')
    return (
      <>
        {token.kind !== 'rect' && edit('Edit title')}
        {hasParts(token.kind) && item(<Rows2 />, 'Add part', () => editor.addPart(token.id))}
        {wrap}
        {item(<Ungroup />, 'Ungroup', editor.remove)}
      </>
    )
  if (token)
    return (
      <>
        {edit('Edit title')}
        {remove()}
      </>
    )
  return (
    <>
      {seq && (
        <>
          {item(faceOf('box'), 'Add box', () => editor.addPerson('box', index))}
          {item(faceOf('actor'), 'Add person', () => editor.addPerson('actor', index))}
          {!!seq.people.length && note}
          {!!seq.people.length && item(<Repeat />, 'Add loop', () => editor.wrap())}
          <ContextMenu.Separator />
          {item(<ListOrdered />, numbersName(seq.isNumbered), editor.toggleNumbers)}
        </>
      )}
      <ViewItems editor={editor} canExpand={!!seq} />
    </>
  )
}
