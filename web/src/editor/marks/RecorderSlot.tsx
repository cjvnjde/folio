import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { EditorView } from '@codemirror/view'
import { VoiceRecorder } from '../../voice/VoiceRecorder'
import { findPlace, goesOn, placeIn } from '../../voice/placing'
import { microphoneBusy, otherRecording } from '../../voice/recorder'
import { useVoice, type VoiceNotes } from '../../voice/voiceNotes'
import { buffer } from '../text/buffer'
import { markAround } from './dictatedMark'
import { insertionPoint } from '../text/newBlock'
import { blockSlot } from '../text/slot'
import { treeTo } from '../text/syntax'
import type { EditorProps } from '../types'

// The recorder in the note. The recording itself goes on without it, for example while
// another note is open.

const { field, place, make } = blockSlot(48)
export const recorderSlot = field

const placeAt = (view: EditorView, pos: number) => {
  const source = view.state.field(buffer)
  return placeIn(source.text, source.raw(pos))
}

// Whether the recorder can stand in the line at a position, where its words will be.
function inLine({ state }: EditorView, pos: number) {
  const line = state.doc.lineAt(pos)
  if (!line.text.trim()) return true
  return goesOn(treeTo(state, line.to), state.doc.toString(), pos)
}

/** Starts a recording at the caret, or below the code or table that holds it. */
export function startRecorder(view: EditorView, { voice, doc, onError }: EditorProps) {
  if (!voice) return
  const { recording } = voice.snapshot()
  if (recording && (recording.phase !== 'failed' || recording.kept)) {
    if (recording.note !== doc.id) onError(otherRecording)
    else voice.reveal()
    return
  }
  if (microphoneBusy()) return onError(otherRecording)
  const { to } = view.state.selection.main
  // What is said next goes behind the mark of what was said before.
  const mark = markAround(view.state, to)
  let pos = mark?.to ?? to
  if (mark && !mark.alone) {
    // The space that was typed for the command stays in front of the mark.
    const before = view.state.sliceDoc(view.state.doc.lineAt(mark.from).from, mark.from)
    const spare = before.length - before.trimEnd().length
    if (spare) view.dispatch({ changes: { from: mark.from - spare, to: mark.from } })
    pos -= spare
  }
  void voice.record(doc.id, placeAt(view, inLine(view, pos) ? pos : insertionPoint(view.state)))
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
    const line = editor.state.doc.lineAt(pos)
    const slot = inLine(editor, pos) ? make(pos, false) : make(line.to)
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
