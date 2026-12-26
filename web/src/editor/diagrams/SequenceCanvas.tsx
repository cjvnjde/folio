import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { DiagramField } from './DiagramField'
import type { SequenceEditor, Typing } from './sequenceEditor'
import type { Sequence } from './sequence'
import type { Picked } from './sequenceStage'

// The canvas of an open sequence diagram: its stage, with the field for a text over it.

export function SequenceCanvas({ editor }: { editor: SequenceEditor }) {
  const { seq, picked, more, typing, big } = useSyncExternalStore(editor.subscribe, editor.getState)
  const { stage, start } = editor
  const sheet = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = sheet.current!
    node.prepend(stage.svg)
    editor.ready()
    const observer = new ResizeObserver(() => stage.resize())
    observer.observe(node.parentElement!)
    return () => observer.disconnect()
  }, [editor, stage])
  useLayoutEffect(() => {
    stage.resize()
    // The toolbar has its place over the page by then.
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!big) return
        const { top, bottom } = editor.bars()
        const page = sheet.current!.parentElement!
        page.style.setProperty('--above', top + 'px')
        page.style.setProperty('--below', bottom + 'px')
        stage.reveal()
      }),
    )
    return () => cancelAnimationFrame(frame)
  }, [editor, stage, big])
  return (
    <div
      className={`diagram-stage is-sequence${seq ? '' : ' is-off'}${typing ? ' is-typing' : ''}`}
      onPointerDown={({ nativeEvent }) => editor.down(nativeEvent)}
      onPointerMove={({ nativeEvent }) => editor.hover(nativeEvent)}
      onPointerLeave={editor.unhover}
      style={big ? undefined : { paddingLeft: start.left, paddingTop: start.top, minHeight: start.height }}
    >
      <div ref={sheet} className="sequence-sheet">
        {typing && <Field key={`${typing.kind} ${typing.id}`} editor={editor} typing={typing} />}
      </div>
      <span className="sr-only" role="status">
        {seq && picked && (more.size ? `${more.size} parts` : nameOf(seq, picked))}
      </span>
    </div>
  )
}

function Field({ editor, typing }: { editor: SequenceEditor; typing: Typing }) {
  const { stage } = editor
  const place = useRef<HTMLDivElement>(null)
  // It stays on its part while that moves.
  useLayoutEffect(() => {
    const follow = () => {
      const at = stage.textOf(typing, typing.atFoot)
      if (!at) return
      const { x, y } = stage.placeOf(at)
      Object.assign(place.current!.style, { left: x + 'px', top: y + 'px' })
    }
    follow()
    stage.moved = follow
    return () => {
      if (stage.moved === follow) stage.moved = undefined
    }
  }, [stage, typing])
  return (
    <div ref={place} className="sequence-field">
      <DiagramField
        editor={editor}
        name={fields[typing.kind]}
        value={editor.textOf(typing)}
        typed={typing.typed}
        optional={typing.kind !== 'person'}
        keep={(text) => editor.rename(typing, text)}
        then={(withMod) => editor.goOn(typing, withMod)}
      />
    </div>
  )
}

const fields: Record<Picked['kind'], string> = {
  person: 'Name',
  message: 'Text of the message',
  note: 'Text of the note',
  frame: 'Title of the frame',
  section: 'Title of the part',
}

/** What is picked, for screen readers. */
function nameOf(seq: Sequence, { kind, id }: Picked) {
  const label = (id: string) => seq.person(id)?.label ?? id
  if (kind === 'person') return label(id)
  const token = seq.get(id)
  if (token?.type === 'message') return `${label(token.from)} to ${label(token.to)}: ${token.text}`
  return token ? `${kind}: ${token.text}` : ''
}
