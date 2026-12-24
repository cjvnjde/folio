import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { EditorView } from '@codemirror/view'
import { VoiceRecorder } from '../voice/VoiceRecorder'
import { findPlace, placeIn } from '../voice/placing'
import { useVoice, type VoiceNotes } from '../voice/voiceNotes'
import { buffer } from './buffer'
import { insertionPoint } from './newBlock'
import { blockSlot } from './slot'
import type { EditorProps } from './types'

// The recorder in the note. The recording itself goes on without it, for example while
// another note is open.

const { field, place, make } = blockSlot(62)
export const recorderSlot = field

const placeAt = (view: EditorView, pos: number) => {
  const source = view.state.field(buffer)
  return placeIn(source.text, source.raw(pos))
}

/** Starts a recording below the line with the caret. */
export function startRecorder(view: EditorView, { voice, doc, onError }: EditorProps) {
  if (!voice) return
  const { recording } = voice.snapshot()
  if (recording && (recording.phase !== 'failed' || recording.kept)) {
    if (recording.note !== doc.id) onError('Another recording is going on. Stop it first.')
    else voice.reveal()
    return
  }
  void voice.record(doc.id, placeAt(view, insertionPoint(view.state)))
}

export function RecorderSlot({
  voice,
  note,
  view,
}: {
  voice: VoiceNotes
  note: string
  view: () => EditorView
}) {
  const { recording } = useVoice(voice)
  const [host, setHost] = useState<HTMLElement>()
  const id = recording?.note === note ? recording.id : undefined
  useLayoutEffect(() => {
    const started = voice.snapshot().recording
    if (!id || !started) return
    const editor = view()
    const source = editor.state.field(buffer)
    const pos = source.cm(findPlace(source.text, started.place))
    const slot = make(editor.state.doc.lineAt(pos).to)
    const now = () => editor.state.field(recorderSlot)?.pos ?? slot.pos
    const show = () => editor.dispatch({ effects: EditorView.scrollIntoView(now(), { y: 'center' }) })
    editor.dispatch({ effects: place.of(slot) })
    // Someone who only opens the note again reads on where they were.
    if (started.phase === 'starting') show()
    setHost(slot.widget.host)
    const leave = voice.followWith(() => placeAt(editor, now()), show)
    return () => {
      leave()
      setHost(undefined)
      if (editor.dom.isConnected) editor.dispatch({ effects: place.of(null) })
    }
  }, [voice, view, id])
  return host && createPortal(<VoiceRecorder voice={voice} />, host)
}
