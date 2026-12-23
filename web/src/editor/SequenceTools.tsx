import { Menu } from '@base-ui/react/menu'
import {
  Check,
  ChevronDown,
  ListOrdered,
  PersonStanding,
  RectangleVertical,
  Repeat,
  Reply,
  Rows2,
  StickyNote,
  Trash2,
  Ungroup,
} from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { MenuPopup } from '../ui/MenuPopup'
import { CanvasTools, Choices, ShelfButton, Tool, ViewTools } from './CanvasTools'
import { hasParts, isFrameKind, type Border, type FrameKind } from './sequence'
import type { SequenceEditor } from './sequenceEditor'
import {
  faceOf,
  frameNames,
  messageEnds,
  MessagePicture,
  personChoices,
  strokeChoices,
} from './sequenceShapes'

/** Adds people, notes and frames, and changes what is picked, below the open diagram. */
export function SequenceTools({ editor }: { editor: SequenceEditor }) {
  const {
    seq,
    picture,
    message: mistake,
    picked,
    more,
  } = useSyncExternalStore(editor.subscribe, editor.getState)
  const [open, setOpen] = useState(false)
  // It opened as code. A mistake already shows in place of the picture.
  if (!seq && !picture) return <CanvasTools message={mistake} />

  // Notes and frames need someone to be about.
  const isEmpty = !seq?.people.length
  const one = more.size ? null : picked
  const person = one?.kind === 'person' ? seq?.person(one.id) : undefined
  const token = one && one.kind !== 'person' ? seq?.get(one.id) : undefined
  const message = token?.type === 'message' ? token : undefined
  const frame = token?.type === 'open' ? token : undefined
  const remove = {
    ...{ person: 'Delete person', message: 'Delete message', note: 'Delete note' },
    ...{ frame: 'Ungroup', section: 'Delete part' },
  }
  const style = (name: string, face: React.ReactNode) => (
    <ShelfButton name={name} face={face} isOpen={open} toggle={() => setOpen(!open)} />
  )
  return (
    <CanvasTools
      message={mistake}
      shelf={
        open &&
        (message || person) && (
          <div className="edit-shelf diagram-shelf">
            {person && (
              <Choices
                label="Shape"
                choices={personChoices}
                chosen={person.kind}
                pick={(kind) => void editor.setPerson(person.id, { kind })}
              />
            )}
            {message && (
              <>
                <Choices
                  label="Line"
                  choices={strokeChoices}
                  chosen={message.stroke}
                  pick={(stroke) => void editor.setMessage(message.id, { stroke })}
                />
                <hr />
                <Choices
                  label="Ends"
                  choices={messageEnds}
                  chosen={message.end}
                  pick={(end) => void editor.setMessage(message.id, { end })}
                />
              </>
            )}
          </div>
        )
      }
    >
      <Tool name="Box" icon={faceOf('box')} disabled={!seq} act={() => editor.addPerson('box')} />
      <Tool
        name="Person"
        className={picked ? 'is-less' : undefined}
        icon={<PersonStanding />}
        disabled={!seq}
        act={() => editor.addPerson('actor')}
      />
      <Tool name="Note" icon={<StickyNote />} disabled={isEmpty} act={editor.addNote} />
      <Tool name="Loop" icon={<Repeat />} disabled={isEmpty} act={() => editor.wrap('loop')} />
      <Frames editor={editor} disabled={isEmpty} pick={editor.wrap} />
      {seq && picked && (
        <>
          <hr />
          {person && style('Shape', faceOf(person.kind))}
          {message && style('Style', <MessagePicture message={message} />)}
          {message && <Tool name="Reply" icon={<Reply />} act={editor.addNext} />}
          {message && message.from !== message.to && (
            <Tool
              name="Busy until reply"
              icon={<RectangleVertical />}
              pressed={message.mark === '+'}
              act={() => editor.toggleBar(message.id)}
            />
          )}
          {frame && isFrameKind(frame.kind) && (
            <Frames editor={editor} frame={frame} pick={(kind) => editor.setKind(frame.id, kind)} />
          )}
          {frame && hasParts(frame.kind) && (
            <Tool name="Add part" icon={<Rows2 />} act={() => editor.addPart(frame.id)} />
          )}
          <Tool
            name={more.size ? 'Delete' : remove[picked.kind]}
            icon={frame ? <Ungroup /> : <Trash2 />}
            act={editor.remove}
          />
        </>
      )}
      <span className="diagram-end">
        <Tool
          name="Numbers"
          className={picked ? 'is-less' : undefined}
          icon={<ListOrdered />}
          disabled={!seq}
          pressed={!!seq?.isNumbered}
          act={editor.toggleNumbers}
        />
        <hr className={picked ? 'is-less' : undefined} />
        <ViewTools editor={editor} canExpand={!!seq} />
      </span>
    </CanvasTools>
  )
}

/** The kinds of frames: to add one, or for the one that is picked. */
function Frames({
  editor,
  frame,
  disabled,
  pick,
}: {
  editor: SequenceEditor
  frame?: Border
  disabled?: boolean
  pick: (kind: FrameKind) => unknown
}) {
  const name = frame ? 'Kind' : 'More frames'
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className={frame ? 'edit-menu has-name' : 'edit-menu is-narrow'}
        title={name}
        aria-label={name}
        disabled={disabled}
      >
        {frame && frameNames[frame.kind as FrameKind]}
        <ChevronDown />
      </Menu.Trigger>
      <MenuPopup
        label={name}
        layer="folio-diagram-layer z-50"
        align="start"
        sideOffset={9}
        // The title of a new frame has the focus.
        finalFocus={() => {
          if (!editor.getState().typing) editor.focus()
          return false
        }}
      >
        <Menu.RadioGroup value={frame?.kind ?? null}>
          {(Object.keys(frameNames) as FrameKind[]).map((kind) => (
            <Menu.RadioItem key={kind} value={kind} closeOnClick onClick={() => void pick(kind)}>
              <span>{frameNames[kind]}</span>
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
